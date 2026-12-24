'use strict';
const $ = (id) => document.getElementById(id);
const desktop = window.hwangsApp || null; // 이름이 같으면 충돌해 앱이 멈추므로 다르게 둔다
const rid = () => crypto.randomUUID();
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k in n ? (n[k] = v) : n.setAttribute(k, v);
  n.append(...kids.filter((x) => x != null && x !== false));
  return n;
}
let toastTimer;
function toast(t, ms = 3500) {
  $('toast').textContent = t; $('toast').classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('on'), ms);
}

/* ---------- 저장되는 설정 ---------- */
const P = Object.assign({ secret: rid() + rid(), name: '', pic: '', url: '', pass: '', mic: '', out: '', voice: 'basic', gate: 'auto', gateAt: 35, over: true, overAt: 'tl', key: 'Control+Shift+M', auto: true, cols: {}, vols: {}, svols: {}, read: {}, q: {} },
  (() => { try { return JSON.parse(localStorage.hwangs || '{}'); } catch { return {}; } })());
P.pip = Object.assign({ corner: 'tr', size: '480', fps: 60, op: 100, bounds: null }, P.pip);
if (P.pip.corner === 'free') P.pip.corner = 'tr'; // 예전 버전에서 직접 옮긴 자리
if (P.gate !== 'manual') P.gate = 'auto'; // 예전 버전의 "항상 열기"는 없앴다
const save = () => { try { localStorage.hwangs = JSON.stringify(P); } catch {} };
save();

/* ---------- 내 PC 사본 (기록, 파일) ---------- */
let db = null;
const openDb = (name) => new Promise((ok) => {
  const r = indexedDB.open(name, 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('events', { keyPath: 'id' }); r.result.createObjectStore('files', { keyPath: 'id' }); };
  r.onsuccess = () => ok(r.result); r.onerror = () => ok(null);
});
const dbDo = (store, mode, fn) => new Promise((ok) => {
  if (!db) return ok(null);
  try {
    const tx = db.transaction(store, mode), r = fn(tx.objectStore(store));
    tx.oncomplete = () => ok(r && r.result); tx.onerror = tx.onabort = () => ok(null);
  } catch { ok(null); }
});

/* ---------- 상태 ---------- */
const sid = rid();
let ws = null, base = '', uid = '', token = '', ice = [], maxFile = 25 << 20, wantOnline = false, retry = 0, pingTimer;
let users = [];
const evs = new Map(), dels = new Set(), chans = new Map(), pics = new Map(); // pics: uid -> 프로필 사진 파일
let curCh = 't-main', limit = 150;
let vc = null, mute = false, deaf = false, mic = null;
let share = null; // {id, stream, h, fps, codec, mult}
const watching = new Map(); // sid -> {mode:'full'|'pip'|'off', stream}
const pcs = new Map(); // pid -> peer connection 정보
const send = (m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));
const sig = (to, data) => send({ t: 'sig', to, data });
const userOf = (s) => users.find((u) => u.sid === s);

/* ---------- 접속 ---------- */
function parseAddr(v) {
  v = v.trim();
  let code = null;
  const i = v.indexOf('#');
  if (i >= 0) { try { code = decodeURIComponent(v.slice(i + 1)); } catch {} v = v.slice(0, i); }
  if (!/^https?:\/\//i.test(v)) v = (/^(localhost|127\.|192\.168\.|10\.)/.test(v) ? 'http://' : 'https://') + v;
  return { url: new URL(v).origin, code };
}
async function login() {
  let a;
  try { a = parseAddr($('inUrl').value); } catch { return status('링크 주소 형식이 맞지 않습니다.'); }
  P.url = a.url; P.name = $('inName').value.trim(); P.pass = ''; P.auto = $('inAuto').checked; save();
  if (desktop) desktop.autostart(P.auto);
  enter($('inCode').value);
}
let pin = '';
async function enter(code) { // code 가 없으면 예전에 받은 통행증으로 바로 들어간다
  pin = code || ''; base = P.url; wantOnline = true;
  $('login').classList.add('busy');
  if (db) db.close();
  db = await openDb('hwangs-' + new URL(base).host);
  evs.clear(); dels.clear();
  merge((await dbDo('events', 'readonly', (s) => s.getAll())) || []);
  connect();
}
async function connect() {
  if (!wantOnline) return;
  status('서버에 들어가는 중입니다. 서버가 쉬고 있었다면 1분쯤 걸립니다.');
  const s = new WebSocket(base.replace(/^http/, 'ws'));
  ws = s;
  s.onopen = () => send({ t: 'join', sid, secret: P.secret, pass: P.pass || undefined, code: pin || undefined, name: P.name });
  s.onmessage = (e) => { if (ws === s) onServer(JSON.parse(e.data)); };
  s.onclose = () => {
    if (ws !== s) return;
    ws = null; clearInterval(pingTimer);
    if (!wantOnline) return;
    status('서버와 연결이 끊겨 다시 연결하는 중입니다.');
    setTimeout(connect, Math.min(8000, 800 * 2 ** retry++));
  };
}
function status(t) {
  if ($('app').hidden) $('loginMsg').textContent = $('busyMsg').textContent = t || '';
  $('net').hidden = !t; $('net').textContent = t || '';
}
function sendVoice() { send({ t: 'voice', ch: vc, mute, deaf, share: share ? share.label : null }); }

function onServer(m) {
  switch (m.t) {
    case 'denied':
      wantOnline = false; P.pass = ''; save(); $('app').hidden = true; $('login').hidden = false; $('login').classList.remove('busy'); status(m.why); $('inCode').value = ''; $('inCode').focus(); break;
    case 'welcome': {
      uid = m.uid; token = m.token; P.pass = m.pass; pin = ''; save(); ice = m.ice; maxFile = m.maxFile; retry = 0;
      $('login').hidden = true; $('app').hidden = false; status('');
      clearInterval(pingTimer); pingTimer = setInterval(() => send({ t: 'ping' }), 30000);
      const have = new Set(m.events.map((e) => e.id));
      const extra = m.full ? [] : [...evs.values()].filter((e) => !have.has(e.id));
      merge(m.events); fetchNew();
      for (let i = 0, part = [], size = 0; i <= extra.length; i++) { // 서버가 잃어버린 기록 되돌려 주기
        const len = i < extra.length ? JSON.stringify(extra[i]).length : 0;
        if (part.length && (i === extra.length || part.length >= 300 || size + len > 250000)) { send({ t: 'seed', list: part }); part = []; size = 0; }
        if (i < extra.length && !dels.has(extra[i].id)) { part.push(extra[i]); size += len; }
      }
      sendVoice(); syncPic().catch((e) => console.warn('프로필 사진', e)); renderAll(true); if (desktop && freshNews().length) showNews(); break;
    }
    case 'users':
      users = m.list; if (vc && !chans.has(vc)) leaveVoice();
      syncPeers(); roomCheck(); renderSide(); renderStage(); break;
    case 'events': {
      const fresh = merge(m.list); fetchNew();
      if (!m.old) for (const e of fresh) if (e.type === 'msg' && e.uid !== uid) notify(e);
      renderAll(); break;
    }
    case 'need':
      (async () => { for (const id of m.files) { const f = await dbDo('files', 'readonly', (s) => s.get(id)); if (f) putFile(id, f.blob).catch(() => {}); } })(); break;
    case 'sig': onSig(m.from, m.data); break;
    case 'sharefull': if (share) { stopShare(); toast(SHARE_FULL, 5000); } break;
  }
}
function merge(list) {
  const fresh = [];
  for (const e of list) {
    if (evs.has(e.id) || dels.has(e.id)) continue;
    evs.set(e.id, e); fresh.push(e);
    if (e.type === 'del') {
      const t = e.data.target; dels.add(t);
      const old = evs.get(t); evs.delete(t);
      dbDo('events', 'readwrite', (s) => s.delete(t));
      const f = old && old.data.file;
      if (f && ![...evs.values()].some((x) => x.data.file && x.data.file.id === f.id)) dbDo('files', 'readwrite', (s) => s.delete(f.id));
    }
  }
  const keep = fresh.filter((e) => evs.has(e.id));
  if (keep.length) dbDo('events', 'readwrite', (s) => { for (const e of keep) s.put(e); });
  chans.clear();
  chans.set('t-main', { id: 't-main', kind: 'text', name: '일반' });
  chans.set('v-main', { id: 'v-main', kind: 'voice', name: '음성방' });
  const ce = [...evs.values()].filter((e) => e.type === 'chan' || e.type === 'chandel').sort((a, b) => a.ts - b.ts);
  for (const e of ce) if (e.type === 'chan') chans.set(e.data.cid, { id: e.data.cid, kind: e.data.kind, name: e.data.name });
  for (const e of ce) if (e.type === 'chandel') chans.delete(e.data.cid);
  pics.clear();
  for (const e of [...evs.values()].filter((e) => e.type === 'pic').sort((a, b) => a.ts - b.ts)) pics.set(e.uid, e.data.file);
  if (!chans.has(curCh)) curCh = [...chans.values()].find((c) => c.kind === 'text')?.id;
  return keep;
}

/* ---------- 알림음, 알림 ---------- */
let ac = null, oc = null; // ac: 마이크 처리, oc: 스피커로 나가는 소리(알림음, 100% 넘게 키운 목소리)
const audioCtx = () => (ac ||= new AudioContext());
function outCtx() {
  if (!oc) { oc = new AudioContext({ latencyHint: 'interactive' }); setSpeaker(); }
  if (oc.state === 'suspended') oc.resume().catch(() => {});
  return oc;
}
function setSpeaker() { if (oc && oc.setSinkId) oc.setSinkId(P.out).catch(() => {}); }
function beep(...freqs) {
  const c = outCtx();
  freqs.forEach((f, i) => {
    const o = c.createOscillator(), g = c.createGain(), t = c.currentTime + i * 0.09;
    o.frequency.value = f; g.gain.setValueAtTime(0.05, t); g.gain.exponentialRampToValueAtTime(0.0005, t + 0.16);
    o.connect(g).connect(c.destination); o.start(t); o.stop(t + 0.17);
  });
}
/* 알림음: 겹치면 차례로 낸다 */
const SOUND = {
  join: [523, 784], leave: [784, 523],            // 음성방에 들어옴 / 나감
  live: [523, 659, 784, 1047],                    // 방송 시작
  viewIn: [988, 1319], viewOut: [1319, 988],      // 내 방송에 들어옴 / 나감
  chat: [659, 988],                               // 채팅
};
let soundAt = 0;
function sound(name) {
  if (deaf) return;
  const now = performance.now(), at = Math.max(now, soundAt), len = SOUND[name].length * 90 + 160;
  if (at - now > 1500) return; // 한꺼번에 몰리면 줄인다
  soundAt = at + len;
  setTimeout(() => beep(...SOUND[name]), at - now);
}
/* 내가 있는 음성방의 변화. 서버만 잠깐 끊긴 친구는 나간 것으로 치지 않는다 */
let roomOf = null;
const inRoom = new Set(), live = new Set(), viewers = new Set(); // viewers: 내 방송을 보는 친구
function roomCheck() {
  if (!vc) { roomOf = null; inRoom.clear(); live.clear(); return; }
  const here = users.filter((u) => u.vc === vc && u.sid !== sid), quiet = roomOf !== vc; // 막 들어왔을 때 이미 있던 친구는 소리 없이
  if (quiet) { roomOf = vc; inRoom.clear(); live.clear(); }
  for (const u of here) {
    if (!inRoom.has(u.sid)) { inRoom.add(u.sid); if (!quiet) sound('join'); }
    if (!u.share) live.delete(u.sid);
    else if (!live.has(u.sid)) { live.add(u.sid); if (!quiet) sound('live'); }
  }
  for (const s of [...inRoom]) {
    if (here.some((u) => u.sid === s)) continue;
    const u = userOf(s);
    if (find('voice', s) && !(u && u.vc)) continue; // 목소리 연결이 살아 있으면 돌아올 때까지 기다린다
    inRoom.delete(s); live.delete(s); sound('leave');
  }
}
function viewer(s, on) {
  if (on && share && !viewers.has(s)) { viewers.add(s); sound('viewIn'); }
  if (!on && viewers.delete(s) && share) sound('viewOut');
}
function notify(e) {
  if (e.data.notice && desktop && noticeVer(e) === 'v' + desktop.version) return; // 이미 그 버전을 쓰고 있다
  if (document.hasFocus() && !document.fullscreenElement) return; // 채팅창을 보고 있을 때는 알리지 않는다
  sound('chat');
  if (desktop) return pop(e);
  if ('Notification' in window && Notification.permission === 'granted') {
    const n = new Notification(e.name, { body: e.data.text.slice(0, 120) || '파일을 보냈습니다', silent: true });
    n.onclick = () => window.focus();
  }
}

/* 새 버전 공지가 오면 4시간을 기다리지 않고 바로 받아 둔다. 설치는 전처럼 앱을 껐다 켤 때 한다 */
let fetched = '';
async function fetchNew() {
  if (!desktop) return;
  const top = [...evs.values()].filter((e) => e.data.notice).map(noticeVer).filter(Boolean).sort((a, b) => verNum(a) - verNum(b)).at(-1);
  if (!top || top === fetched || verNum(top) <= verNum(desktop.version)) return;
  fetched = top;
  for (let i = 0; i < 5 && fetched === top; i++) { // 인터넷이 잠깐 불안하면 1분 간격으로 다시 해 본다
    const { state, version } = await desktop.checkUpdate().catch(() => ({ state: 'fail' }));
    if (state === 'loading' && upState !== 'ready' && upState !== 'check') upMsg(state, version);
    if (state !== 'fail' && state !== 'latest') return;
    await new Promise((ok) => setTimeout(ok, 60e3));
  }
}
const noticeVer = (e) => (/v\d+(\.\d+)*/.exec(e.data.text) || [''])[0];
/* 게임 위 왼쪽 위에 뜨는 채팅 알림. 누르면 황스코드 창이 뜨고, 알림이 없는 곳은 클릭이 뒤의 게임으로 통과한다. 같은 사람이 이어서 보내면 한 장에 모은다 */
let pops = null, popNo = 0, popLive = false;
function popBox() {
  if (!pops) {
    const win = window.open('about:blank', 'alert' + ++popNo);
    if (!win) return null;
    const d = win.document, css = d.createElement('link'), box = d.createElement('div');
    d.title = '황스코드 알림'; css.rel = 'stylesheet'; css.href = new URL('style.css', location.href).href;
    d.documentElement.style.colorScheme = 'normal'; d.body.style.background = 'transparent';
    d.head.append(css); box.className = 'pops'; d.body.replaceChildren(box); pops = { win, box, cards: [] };
    new win.ResizeObserver(popRoom).observe(box);
  }
  return pops;
}
const popIcon = (d) => { const ic = el('span', { className: 'av' }); ic.innerHTML = `<svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`; return ic; };
function popMore(me) { if (me.cards.length > 3) popOut(me, me.cards.find((c) => c.who !== 'get')); } // 받는 중 알림은 다 받을 때까지 남긴다
function popWait(me, c) { clearTimeout(c.timer); if (c.who !== 'get') c.timer = setTimeout(() => popOut(me, c), 6000); }
function popClick(me, c) { c.at = Date.now(); c.n.onclick = () => { if (Date.now() - c.at < 500 || !me.cards.includes(c)) return; c.go(); popOut(me, c); }; } // 뜨는 순간 우연히 누른 것은 넘긴다
/* 업데이트 알림 */
function popGo(who, kind, icon, title, sub, go) {
  const me = popBox(); if (!me) return null;
  const c = { who, go, n: el('div', { className: `pop go ${kind}` }, icon, el('div', { className: 'grow' }, el('b', { textContent: title }), sub)) };
  popClick(me, c);
  const get = who === 'notice' && me.cards.find((x) => x.who === 'get');
  if (get) { me.cards.splice(me.cards.indexOf(get), 0, c); get.n.before(c.n); } else { me.cards.push(c); me.box.append(c.n); }
  popMore(me); popWait(me, c); popRoom();
  return c;
}
/* 새 버전 받는 중 → 업데이트 완료. 황스코드를 보고 있을 때는 왼쪽 아래 칸이 보여 주므로 띄우지 않는다 */
const looking = () => document.hasFocus() && !document.fullscreenElement;
let getQuiet = 0;
const getCard = () => pops && pops.cards.find((c) => c.who === 'get');
const openApp = () => { getQuiet = Date.now() + 1500; desktop.showWin(); };
function popPct(n) {
  let c = getCard();
  if (!c) {
    if (looking() || Date.now() < getQuiet) return;
    c = popGo('get', 'get', el('span', { className: 'av' }, el('i')), '새 버전 받는 중', el('progress', { max: 100 }), openApp);
    if (!c) return;
  }
  c.n.querySelector('i').textContent = n; c.n.querySelector('progress').value = n;
}
async function popReady() {
  const c = getCard(), me = pops;
  if (c) { popPct(100); await new Promise((ok) => setTimeout(ok, 300)); }
  if (!looking()) { sound('chat'); popGo('ready', 'up', popIcon('M5 12.5l5 5L19 7'), '업데이트 완료', el('p', { textContent: '클릭하여 다시 시작해 주세요' }), () => desktop.install()); }
  if (c) { await new Promise((ok) => setTimeout(ok, 350)); if (me.cards.includes(c)) popOut(me, c); }
}
let hot = null;
function popAt(x, y) { // 마우스가 누를 수 있는 알림 위에 있으면 클릭을 받고, 조금 더 오래(15초) 남는다
  const n = pops && x >= 0 && pops.win.document.elementFromPoint(x, y)?.closest('.go'), c = (n && pops.cards.find((k) => k.n === n)) || null;
  if (c === hot) return;
  if (hot) { hot.n.classList.remove('hot'); if (pops && pops.cards.includes(hot)) popWait(pops, hot); }
  if (c) { c.n.classList.add('hot'); clearTimeout(c.timer); const me = pops; if (c.who !== 'get') c.timer = setTimeout(() => popOut(me, c), 15e3); }
  if (!c !== !hot) desktop.alertHit(!!c);
  hot = c;
}
function pop(e) {
  if (e.data.notice) return popGo('notice', 'up', popIcon('M12 4v11M7 10.5l5 5 5-5M5 20h14'), '새 버전이 나왔습니다', el('p', { textContent: noticeVer(e) }), openApp);
  const me = popBox(); if (!me) return;
  const f = e.data.file, who = e.uid;
  const line = el('p', { textContent: e.data.text.slice(0, 200) || (/^image\//.test(f?.mime) ? '사진을 보냈습니다' : `파일을 보냈습니다: ${f?.name || ''}`) });
  let c = me.cards.at(-1);
  if (c && c.who === who) { c.text.append(line); while (c.text.children.length > 4) c.text.children[1].remove(); }
  else {
    const text = el('div', { className: 'grow' }, el('b', { textContent: e.name }), line);
    c = { who, text, go: openApp, n: el('div', { className: 'pop go' }, avatar(e.uid, e.name), text) };
    popClick(me, c);
    me.cards.push(c); me.box.append(c.n);
    popMore(me);
  }
  popWait(me, c); popRoom();
}
async function popOut(me, c) { // 옅어지며 왼쪽으로 빠지고, 아래 것들이 그 자리로 미끄러져 올라온다
  clearTimeout(c.timer); if (!me.cards.includes(c)) return; // 이미 나간 알림
  me.cards.splice(me.cards.indexOf(c), 1); c.n.classList.remove('go');
  const h = c.n.offsetHeight + 'px'; c.n.style.minHeight = 0;
  try {
    await c.n.animate([{ height: h, marginBottom: '8px', opacity: 1, transform: 'none' }, { height: h, marginBottom: '8px', opacity: 0, transform: 'translateX(-28px)', offset: 0.6 }, { height: '0px', marginBottom: '0px', opacity: 0, transform: 'translateX(-28px)' }],
      { duration: 700, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' }).finished;
  } catch {}
  c.n.remove();
  if (pops === me && !me.box.children.length) closePops(); else popRoom();
}
function popRoom() {
  const live = !!pops && pops.cards.some((c) => c.go);
  if (live !== popLive) { popLive = live; if (!live) popAt(-1, -1); desktop.alertLive(live); }
  if (over && P.overAt === 'tl') over.box.style.paddingTop = (pops ? pops.box.offsetHeight : 0) + 'px'; // 말하는 사람 이름은 알림 아래로 비켜 준다
}
function closePops() { if (pops) { const w = pops.win; pops = null; try { w.close(); } catch {} popRoom(); } }

/* ---------- 업데이트 소식 ----------
   새 기능을 올릴 때 맨 위에 [버전, [항목...]] 을 하나 더한다. 버전은 1.1.(Actions 번호) 이다. 사진은 public 폴더의 news-*.png
   업데이트하고 처음 들어오면 마지막으로 본 버전(P.news)보다 새로운 것만 펼쳐 보이고, 나머지는 "이전 업데이트 보기" 안에 접어 둔다 */
const NEWS = [
  ['1.1.21', [['vol', '친구 목소리는 300%까지', '목소리가 작은 친구는 이름 아래 막대를 더 올려 주세요. 눈금이 100%이고, 지나갈 때 한 번 걸려요.', 'news-loud.png'], ['door', '새로워진 닫기 창', 'X를 누르면 나오는 창이 새 디자인에 맞게 바뀌었어요. 최소화하면 통화와 채팅 알림은 계속돼요.', 'news-quit.png']]],
  ['1.1.20', [['split', '통화는 왼쪽, 채팅은 오른쪽', '음성방과 채팅방이 색으로 나뉘어요. 화면 공유, 설정, 통화 나가기 버튼도 왼쪽 아래로 모았어요.', 'news-area.png'],['bell', '업데이트도 왼쪽 위 알림으로', '게임 중에도 새 버전이 나온 것, 받는 중, 업데이트 완료가 차례로 떠요. 업데이트 완료를 누르면 바로 새 버전으로 다시 시작해요.', 'news-alerts.png'], ['chat', '채팅 알림을 누르면 황스코드로', '게임 중에 뜬 친구 채팅 알림을 누르면 황스코드 창이 바로 떠요.']]],
  ['1.1.19', [['down', '새 버전 받는 중을 눈으로', '새 버전 공지가 뜨면 왼쪽 아래에 몇 퍼센트까지 받았는지 나와요. 다 받으면 다시 시작과 나중에 버튼으로 바뀌어요.', 'news-down.png']]],
  ['1.1.18', [['list', '새로워진 것만 먼저', '업데이트하면 지난번에 쓰던 버전보다 새로워진 것만 나와요. 예전 소식은 맨 아래 이전 업데이트 보기에서 버전을 누르면 펼쳐져요.', 'news-past.png']]],
  ['1.1.17', [['bell', '공지에서 바로 확인', '새 버전 공지의 여기를 누르면 설정이 열리고 업데이트 확인까지 바로 돼요. 받는 동안에는 점 세 개가 움직여요.', 'news-notice.png']]],
  ['1.1.16', [['bell', '새 버전은 알아서 바로', '새 버전 공지가 뜨면 황스코드가 바로 받아 둬요. 쓰던 앱은 꺼지지 않고, 다음에 껐다 켜면 새 버전이 돼요.']]],
  ['1.1.15', [['pip', 'PIP에 닫기 버튼', 'PIP에 마우스를 올리면 오른쪽 위에 X가 나와요. 누르면 PIP만 닫히고, 화면은 황스코드 안에서 계속 볼 수 있어요.', 'news-pip.png']]],
  ['1.1.14', [['voice', '게임 중에도 끊기지 않는 목소리', '게임이 컴퓨터를 많이 쓰거나 인터넷이 흔들려도 목소리가 덜 밀리고 덜 끊겨요. 따로 설정할 건 없어요.']]],
  ['1.1.13', [
    ['duo', '두 명 화면을 동시 시청', '한 음성방에서 2명까지 함께 공유할 수 있어요. 한 명씩 골라 보거나, 동시 시청을 누르면 반반으로 나눠 보여 줘요.', 'news-duo.png'],
    ['vol', '목소리도 게임 소리도 200%까지', '작게 들리면 막대를 올려 주세요. 가운데 눈금이 100%이고, 지나갈 때 한 번 걸려서 맞추기 쉬워요.', 'news-vol.png'],
    ['door', '친구가 있는 음성방이 반짝', '친구가 음성방에 있으면 민트빛이 천천히 들어왔다 나가요. 그 방을 누르면 바로 들어가요.', 'news-join.png'],
  ]],
  ['1.1.12', [
    ['chat', '게임 중에도 채팅이 보여요', '황스코드를 최소화하거나 전체 화면으로 게임을 하고 있으면, 왼쪽 위에 누가 무슨 말을 했는지 소리와 함께 떠요.', 'news-chat.png'],
    ['sound', '마이크는 빼고 출력 소리만', '화면을 공유하면 게임, 영상, 음악 소리만 나가요. 따로 설정하지 않아도 내 목소리가 섞이지 않아요.', 'news-sound.png'],
    ['fps', '프레임을 숫자 하나로', '방송을 볼 때 왼쪽 위에 지금 받고 있는 프레임이 나와요. PIP와 전체 화면에서도 보여요.', 'news-fps.png'],
  ]],
  ['1.1.11', [['bell', '새 버전 공지', '새 버전이 나오면 채팅방에 공지가 올라와요.']]],
  ['1.1.9', [
    ['pip', '마음대로 움직이는 PIP', '끌면 옮겨지고, 테두리를 잡으면 크기가 바뀌고, 더블클릭하면 전체 화면이 돼요. 마우스를 올리면 볼륨 바도 나와요.'],
    ['sound', '여러 가지 알림음', '음성방에 들어오고 나갈 때, 방송을 시작할 때, 채팅이 올 때 서로 다른 소리가 나요.'],
    ['voice', '내 목소리 들어 보기', '설정에서 마이크 감도를 직접 맞추고, 친구에게 들리는 내 목소리를 미리 들어 볼 수 있어요.'],
  ]],
  ['1.1.8', [['list', '프로필 사진과 새 설정 창', '프로필 사진을 넣을 수 있고, 설정과 종료 창이 황스코드 모양으로 바뀌었어요.']]],
  ['1.1.7', [['chat', '사람마다 다른 색의 채팅', '채팅이 말풍선으로 바뀌고, 사람마다 색이 달라서 누가 한 말인지 바로 보여요.']]],
];
const NEWS_ICON = {
  split: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M10 5v14"/>',
  down: '<path d="M12 4v11M7 10.500l5 5 5-5M5 20h14"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6h.01M4 12h.01M4 18h.01"/>',
  voice: '<path d="M9 4h6v9a3 3 0 0 1-6 0z"/><path d="M5 11.500a7 7 0 0 0 14 0M12 18.500V21"/>',
  duo: '<path d="M3 5h18v14H3zM12 5v14"/>',
  door: '<path d="M14 4h5v16h-5"/><path d="M4 12h10M10 8l4 4-4 4"/>',
  chat: '<path d="M4 5h16v11H11l-5 4v-4H4z"/><path d="M8 9.5h8M8 12.5h5"/>',
  fps: '<path d="M4 18a9 9 0 1 1 16 0"/><path d="M12 14l4-5"/>',
  sound: '<path d="M4 9.5v5h3.5L12 18.5v-13L7.500 9.500z"/><path d="M15.500 9a4 4 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11"/>',
  pip: '<path d="M3 5h18v14H3z"/><path d="M12 12h6v4h-6z" fill="currentColor"/>',
  vol: '<path d="M4 20v-4M9 20v-8M14 20V9M19 20V4"/>',
  bell: '<path d="M6 16.500V11a6 6 0 0 1 12 0v5.500l1.500 1.500h-15zM10 20.500h4"/>',
};
const verNum = (v) => v.replace('v', '').split('.').reduce((n, x) => n * 1e4 + Number(x), 0);
const freshNews = () => { // 마지막으로 본 버전보다 새로운 것. 1.1.17 까지는 날짜로 적어 두었다
  const at = { '2026-12-24': 12, '2026-12-24-2': 13, '2026-12-24-3': 14, '2026-12-24-4': 15, '2026-12-24-5': 16, '2026-12-24-6': 17 }[P.news];
  const seen = verNum(at ? '1.1.' + at : /^\d+\.\d+\.\d+$/.test(P.news) ? P.news : '1.1.11');
  return NEWS.filter(([v]) => verNum(v) > seen);
};
if (!P.news && !P.name) { P.news = NEWS[0][0]; save(); } // 처음 설치한 사람에게는 띄우지 않는다
function newsItem([icon, title, text, img]) {
  const i = el('span', { className: 'ni' }); i.innerHTML = `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${NEWS_ICON[icon]}</svg>`;
  return el('article', {}, i, el('div', {}, el('h3', { textContent: title }), el('p', { textContent: text }), img && el('img', { src: img, alt: title + ' 화면' })));
}
function fold(cls, head, body) { // 화살표가 오른쪽을 보다가, 누르면 아래를 보며 펼쳐진다
  const top = el('summary', {}), d = el('details', { className: cls }, top, ...body);
  top.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>'; top.append(...head);
  d.ontoggle = () => { if (d.open) setTimeout(() => { if (d.getBoundingClientRect().bottom > $('nList').getBoundingClientRect().bottom) top.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 230); };
  return d;
}
function showNews() {
  if ($('dNews').open) return;
  $('nVer').textContent = desktop ? 'v' + desktop.version : '';
  const now = freshNews(); if (!now.length) now.push(NEWS[0]); // 설정에서 다시 열면 최신 버전 소식
  const past = NEWS.filter((n) => !now.includes(n));
  $('nList').replaceChildren(...now.flatMap(([v, items]) => [now.length > 1 && el('h4', { textContent: 'v' + v }), ...items.map(newsItem)]).filter(Boolean));
  if (past.length) $('nList').append(fold('past', ['이전 업데이트 보기'], past.map(([v, items]) => fold('ver', [el('b', { textContent: 'v' + v }), el('span', { textContent: items.map((x) => x[1]).join(', ') })], items.map(newsItem)))));
  $('dNews').showModal(); $('nList').scrollTop = 0;
}

/* ---------- 음성 ----------
   mic: 마이크 원본(크기 측정용), out: 친구에게 나가는 복사본. 감도 문은 복사본을 켜고 끄기만 해서 지연이 없다. */
const strongReady = () => typeof window.createStrongNoise === 'function';
async function getMic() {
  const strong = P.voice === 'strong' && strongReady(), on = P.voice !== 'fast';
  const c = { echoCancellation: on, noiseSuppression: on && !strong, autoGainControl: on, channelCount: 1 };
  let m = null;
  try { m = await navigator.mediaDevices.getUserMedia({ audio: P.mic ? { ...c, deviceId: { exact: P.mic } } : c }); }
  catch { if (P.mic) try { m = await navigator.mediaDevices.getUserMedia({ audio: c }); } catch {} }
  if (m && strong) try { const raw = m; m = await window.createStrongNoise(audioCtx(), raw); m.raw = raw; } catch (e) { console.warn('강한 소음 제거', e); toast('강한 소음 제거를 켜지 못해 가공 없이 보냅니다.'); }
  return m;
}
const stopMic = () => { if (mic) for (const t of [...mic.getTracks(), ...(mic.raw ? mic.raw.getTracks() : []), out]) t.stop(); mic = out = null; };
const GATE = `// 마이크 소리 크기를 약 10ms 마다 알려준다
registerProcessor('level', class extends AudioWorkletProcessor {
  constructor() { super(); this.sum = 0; this.n = 0; }
  process([input]) {
    const x = input[0];
    if (x) { for (let i = 0; i < x.length; i++) this.sum += x[i] * x[i]; this.n += x.length; }
    if (this.n >= sampleRate / 100) { this.port.postMessage(Math.sqrt(this.sum / this.n)); this.sum = this.n = 0; }
    return true;
  }
});
`;
let gateFail = false, gateTimer;
let out = null, micSrc = null, micNode = null, gateReady = null;
let level = 0, floor = 0.004, openUntil = 0, gateOpen = true;
const db2 = (x) => Math.max(0, Math.min(100, (20 * Math.log10(x || 1e-6) + 70) * 100 / 60)); // -70~-10dB 를 0~100 으로
const threshold = () => (P.gate === 'manual' ? 10 ** ((P.gateAt * 0.6 - 70) / 20) : Math.min(0.05, Math.max(0.0035, floor * 3)));
function onLevel(x) { // 약 10ms 마다
  level = x;
  floor = x < floor ? floor * 0.8 + x * 0.2 : floor * 1.0015; // 조용할 때의 소음 크기를 따라간다
  if (x > threshold()) openUntil = performance.now() + 350;
  const open = performance.now() < openUntil;
  if (open !== gateOpen) { gateOpen = open; applyMute(); }
}
async function meter() {
  clearInterval(gateTimer);
  if (micSrc) { micSrc.disconnect(); if (micNode.port) micNode.port.onmessage = null; micNode.disconnect(); }
  micSrc = micNode = null; level = 0; gateOpen = gateFail;
  if (!mic) return;
  const m = mic, c = audioCtx();
  try {
    gateReady ||= c.audioWorklet.addModule(URL.createObjectURL(new Blob([GATE], { type: 'text/javascript' }))); await gateReady;
    if (mic !== m) return;
    micNode = new AudioWorkletNode(c, 'level', { numberOfOutputs: 0 });
    micNode.port.onmessage = (e) => onLevel(e.data);
    micSrc = c.createMediaStreamSource(m); micSrc.connect(micNode); c.resume();
  } catch { // 예비 방식: 타이머로 크기를 잰다
    try {
      if (mic !== m) return;
      micNode = c.createAnalyser(); micNode.fftSize = 1024;
      micSrc = c.createMediaStreamSource(m); micSrc.connect(micNode); c.resume();
      const buf = new Float32Array(512), node = micNode;
      gateTimer = setInterval(() => { node.getFloatTimeDomainData(buf); let s = 0; for (const x of buf) s += x * x; onLevel(Math.sqrt(s / buf.length)); }, 10);
    } catch (e) { console.warn('감도 측정', e); gateFail = gateOpen = true; }
  } // 측정이 안 되면 항상 열어 둔다
  applyMute();
}
async function openMic() {
  mic = await getMic();
  if (!mic) return false;
  out = mic.getAudioTracks()[0].clone(); applyMute(); await meter();
  return true;
}
const applyMute = () => { if (out) out.enabled = !mute && !deaf && gateOpen; if (mon) mon.track.enabled = gateOpen; };
/* 내 목소리 듣기: 친구에게 나가는 것과 같은 소리(소음 제거, 감도 적용)를 내 스피커로 들려 준다. 통화 밖에서도 된다 */
let mon = null, hearing = false;
function monitor(on) {
  if (mon) { mon.src.disconnect(); mon.track.stop(); mon = null; }
  if (!on || !mic) return;
  const track = mic.getAudioTracks()[0].clone(), src = outCtx().createMediaStreamSource(new MediaStream([track]));
  src.connect(outCtx().destination); mon = { track, src }; applyMute();
}
async function hear(on) {
  if (on === hearing) return;
  hearing = on; $('oHear').ariaPressed = String(on); $('oHear').textContent = on ? '그만 듣기' : '내 목소리 듣기';
  if (on && !mic && !(await openMic())) { hear(false); return toast('마이크를 열 수 없습니다. 위에서 다른 마이크를 골라 보세요.'); }
  monitor(hearing);
  if (!hearing && !vc && !joining) { stopMic(); meter(); } // 통화 중이 아니면 마이크를 다시 끈다
}
let joining = false;
async function joinVoice(ch) {
  if (vc === ch || joining) return;
  joining = true;
  try {
    if (vc) leaveVoice();
    if (!mic) {
      if (!(await openMic())) toast('마이크를 쓸 수 없어 듣기만 가능합니다. 설정에서 마이크를 확인해 주세요.', 6000);
    }
    vc = ch; roomCheck(); sendVoice(); syncPeers(); beep(520, 780); setHotkey(); if (desktop) desktop.inCall(true); openOverlay(); renderAll();
  } finally { joining = false; }
}
function leaveVoice() {
  if (share) stopShare();
  for (const p of [...pcs.values()]) closePc(p, true, true);
  watching.clear(); closePip();
  vc = null; hear(false); roomCheck(); sendVoice();
  stopMic(); meter(); setHotkey(); closeOverlay(); if (desktop) desktop.inCall(false);
  beep(520, 390); renderAll();
}
async function changeMic() {
  if (!mic) return;
  stopMic();
  if (!(await openMic())) { hear(false); return toast('이 마이크를 열 수 없습니다.'); }
  monitor(hearing);
  for (const p of pcs.values()) if (p.kind === 'voice') { const s = p.pc.getSenders()[0]; if (s) s.replaceTrack(out); }
}
function toggleMute() { mute = deaf ? false : !mute; if (!mute) deaf = false; applyMute(); applyAllAudio(); sendVoice(); beep(mute ? 390 : 620); renderSide(); }
function toggleDeaf() { deaf = !deaf; applyMute(); applyAllAudio(); sendVoice(); renderSide(); }
async function setHotkey() {
  if (desktop && !(await desktop.muteKey(vc ? P.key : ''))) toast('음소거 단축키를 다른 프로그램이 쓰고 있습니다. 설정에서 바꿔 주세요.', 6000);
}

/* ---------- PC끼리 직접 연결 ----------
   voice: 두 사람당 하나, 양방향. sid 가 작은 쪽이 먼저 건다.
   out/in: 화면 보내기/받기. 보겠다고 누른 사람에게만 만든다. */
function newPc(kind, peer, pid) {
  const pc = new RTCPeerConnection({ iceServers: ice, bundlePolicy: 'max-bundle' });
  const p = { pid, kind, peer, pc, at: Date.now(), q: Promise.resolve(), audio: null, stats: {} };
  pcs.set(pid, p);
  pc.onicecandidate = (e) => e.candidate && sig(peer, { pid, ice: e.candidate });
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed') {
      closePc(p, true);
      if (kind === 'in' || kind === 'voice') setTimeout(syncPeers, 2000);
    }
    renderSide();
  };
  pc.ontrack = (e) => {
    try { e.receiver.jitterBufferTarget = 0; } catch {} // 쌓아두는 시간을 최소로 (흔들리면 자동으로 늘어난다)
    if (e.track.kind === 'audio') {
      const a = new Audio(); a.srcObject = new MediaStream([e.track]); p.audio = a;
      applyAudio(p); a.play().catch(() => {});
    } else if (kind === 'in') {
      const w = watching.get(peer);
      if (w) { w.stream = new MediaStream([e.track]); if (pip && pip.sid === peer) pip.video.srcObject = w.stream; renderStage(); }
    }
  };
  return p;
}
const queue = (p, fn) => { p.q = p.q.then(() => p.pc.signalingState !== 'closed' && fn()).catch((e) => console.warn(p.kind, e)); };
function applyAudio(p) {
  if (!p.audio) return;
  const u = userOf(p.peer);
  const v = volOf(p.kind === 'in' ? P.svols : P.vols, u ? u.uid : '') / 100;
  if (v > 1) try { // 100% 위로는 증폭기를 거친다. 갑자기 큰 소리는 눌러서 찢어지지 않게 한다
    if (!p.boost) {
      const c = outCtx(), src = c.createMediaStreamSource(p.audio.srcObject), gain = c.createGain(), lim = c.createDynamicsCompressor(), trim = c.createGain();
      lim.threshold.value = -1.5; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.12;
      trim.gain.value = 1 / 1.104; // 압축기가 저절로 키우는 만큼 되돌려, 200%가 정말 2배, 300%가 3배가 되게 한다
      src.connect(gain).connect(lim).connect(trim).connect(c.destination); p.boost = { src, gain, lim, trim };
    }
    p.boost.gain.gain.value = deaf ? 0 : v;
  } catch (e) { console.warn('음량 증폭', e); unboost(p); }
  else unboost(p);
  p.audio.volume = Math.min(1, v);
  p.audio.muted = deaf || !!p.boost; // 증폭 중에는 원래 재생을 끈다
  if (p.audio.setSinkId) p.audio.setSinkId(P.out).catch(() => {});
}
function unboost(p) { if (p.boost) { p.boost.src.disconnect(); p.boost.gain.disconnect(); p.boost.lim.disconnect(); p.boost.trim.disconnect(); p.boost = null; } }
/* 볼륨 막대: 친구 목소리는 0~300%, 공유 소리는 0~200%. 눈금이 100% 이고, 끌고 지나갈 때 거기서 한 번 걸린다. 키보드로는 1씩 움직인다 */
const volMax = (store) => (store === P.vols ? 300 : 200);
const volOf = (store, id) => Math.min(volMax(store), store[id] ?? 100);
let dragged = null; // 지금 끌고 있는 막대
function notch(r) {
  r.addEventListener('pointerdown', () => {
    dragged = r; const w = r.ownerDocument.defaultView, ends = ['pointerup', 'pointercancel']; // 막대 밖에서 놓아도 알아챈다
    const end = () => { for (const t of ends) w.removeEventListener(t, end, true); if (dragged === r) dragged = null; setTimeout(() => { if (sideLate) renderSide(); }); };
    for (const t of ends) w.addEventListener(t, end, true);
  });
  r.addEventListener('input', () => { if (dragged === r && Math.abs(r.value - 100) <= 10) r.value = 100; });
}
const applyAllAudio = () => { for (const p of pcs.values()) applyAudio(p); };
function closePc(p, tell, left) {
  if (!pcs.delete(p.pid)) return;
  if (tell) sig(p.peer, { pid: p.pid, bye: true, left: !!left });
  p.pc.close(); unboost(p);
  if (p.audio) p.audio.srcObject = null;
  if (p.kind === 'in' && watching.has(p.peer)) watching.get(p.peer).stream = null;
}
const find = (kind, peer) => [...pcs.values()].find((p) => p.kind === kind && p.peer === peer);

function syncPeers() {
  if (!vc || !ws) return;
  const here = new Set(users.filter((u) => u.vc === vc && u.sid !== sid).map((u) => u.sid));
  for (const p of [...pcs.values()]) {
    if (here.has(p.peer)) { p.absent = 0; continue; }
    // 서버만 잠깐 끊긴 경우 통화를 유지하려고 15초 기다린다 (정상 퇴장은 bye 로 바로 정리)
    p.absent ||= Date.now();
    if (Date.now() - p.absent > 15000) { closePc(p); if (p.kind === 'out') viewers.delete(p.peer); }
  }
  roomCheck();
  for (const s of here) if (sid < s) {
    const p = find('voice', s); // 거는 신호나 대답이 중간에 사라지면 영영 기다리게 되므로 6초 뒤 다시 건다
    if (p && p.pc.signalingState === 'have-local-offer' && Date.now() - p.at > 6000) closePc(p, true);
    if (!find('voice', s)) callVoice(s);
  }
  for (const [s, w] of watching) {
    const u = userOf(s);
    if (here.has(s) && u.share) {
      w.gone = 0;
      if (!find('in', s) && Date.now() - (w.asked || 0) > 4000) { w.asked = Date.now(); sig(s, { watch: true, mode: pip && pip.sid === s && pip.full ? 'full' : w.mode, fps: P.pip.fps }); }
    } else { w.gone ||= Date.now(); if (Date.now() - w.gone > 15000 || (u && u.vc && u.vc !== vc)) unwatch(s); }
  }
}
setInterval(syncPeers, 3000);

function addMic(pc) {
  if (!mic) return;
  return pc.addTrack(out, mic);
}
function callVoice(peer) {
  const p = newPc('voice', peer, rid());
  if (!addMic(p.pc)) p.pc.addTransceiver('audio', { direction: 'recvonly' });
  twice(p.pc);
  offer(p, 'voice');
}
const offer = (p, kind) => queue(p, async () => { await p.pc.setLocalDescription(); sig(p.peer, { pid: p.pid, kind, sdp: p.pc.localDescription }); });

function onSig(from, d) {
  if (!d || !vc) return;
  if ('watch' in d) {
    const old = find('out', from);
    if (old) closePc(old);
    if (d.watch && share) sendScreen(from, d.mode, d.fps);
    viewer(from, d.watch);
    return;
  }
  if (d.quality) { const p = find('out', from); if (p) { p.mode = d.quality; p.fps = d.fps; applyQuality(p); } return; }
  if (d.sdp && d.sdp.type === 'offer') {
    const kind = d.kind === 'scr' ? 'in' : 'voice';
    if (kind === 'in' && !watching.has(from)) return sig(from, { pid: d.pid, bye: true });
    const old = find(kind, from);
    if (old) closePc(old);
    const p = newPc(kind, from, d.pid);
    return queue(p, async () => {
      await p.pc.setRemoteDescription({ type: 'offer', sdp: kind === 'voice' ? short(d.sdp.sdp) : d.sdp.sdp });
      if (kind === 'voice') { addMic(p.pc); twice(p.pc); }
      const a = await p.pc.createAnswer();
      if (kind === 'in') a.sdp = stereo(a.sdp);
      await p.pc.setLocalDescription(a);
      sig(from, { pid: p.pid, sdp: p.pc.localDescription });
    });
  }
  const p = pcs.get(d.pid);
  if (!p || p.peer !== from) return;
  if (d.sdp) queue(p, async () => {
    const s = { type: 'answer', sdp: p.kind === 'out' ? startRate(stereo(d.sdp.sdp), p) : short(d.sdp.sdp) };
    await p.pc.setRemoteDescription(s);
    if (p.kind === 'out') applyQuality(p);
  });
  else if (d.ice) queue(p, () => p.pc.addIceCandidate(d.ice));
  else if (d.bye) {
    closePc(p);
    if (p.kind === 'out' && d.left) viewers.delete(from); // 음성방을 나간 것이라 나가는 소리가 따로 난다
    if (p.kind === 'in' && d.left) unwatch(from);
    renderStage(); renderSide();
  }
}
/* 목소리 조각마다 바로 앞 조각을 한 번 더 실어 보내서(RED), 인터넷에서 조각이 사라져도 다음 조각으로 채운다 */
function twice(pc) {
  try {
    const all = RTCRtpReceiver.getCapabilities('audio').codecs, red = (c) => /\/red$/i.test(c.mimeType);
    if (all.some(red)) for (const t of pc.getTransceivers()) t.setCodecPreferences([...all.filter(red), ...all.filter((c) => !red(c))]);
  } catch (e) { console.warn('음성 이중 전송', e); }
}
/* 음성을 20ms 대신 10ms 단위로 잘라 보내기 */
const short = (sdp) => sdp.replace(/a=ptime:.*\r\n/g, '').replace(/(a=rtpmap:\d+ opus.*\r\n)/i, '$1a=ptime:10\r\n');
/* 게임 소리를 스테레오 고음질로 */
function stereo(sdp) {
  const m = sdp.match(/a=rtpmap:(\d+) opus/i);
  return m ? sdp.replace(new RegExp(`a=fmtp:${m[1]} (.*)`), `a=fmtp:${m[1]} $1;stereo=1;sprop-stereo=1;maxaveragebitrate=192000`) : sdp;
}
/* 처음부터 선명하게 시작 */
function startRate(sdp, p) {
  const kbps = Math.round(target(p).rate * 0.5 / 1000);
  return sdp.split(/(?=^m=)/m).map((s) => {
    if (!s.startsWith('m=video')) return s;
    const pt = s.match(/^m=video \d+ \S+ (\d+)/)[1], extra = `x-google-start-bitrate=${kbps}`;
    return new RegExp(`a=fmtp:${pt} `).test(s) ? s.replace(new RegExp(`(a=fmtp:${pt} [^\r\n]*)`), `$1;${extra}`)
      : s.replace(new RegExp(`(a=rtpmap:${pt} [^\r\n]*)`), `$1\r\na=fmtp:${pt} ${extra}`);
  }).join('');
}

/* ---------- 화면공유: 보내는 쪽 ---------- */
const RATE = { '720,30': 4e6, '720,60': 6e6, '1080,30': 8e6, '1080,60': 12e6, '1440,30': 14e6, '1440,60': 20e6 };
const PIP_H = 540;
function target(p) {
  const srcH = share.stream.getVideoTracks()[0].getSettings().height || share.h;
  if (p.mode === 'full') return { rate: RATE[`${share.h},${share.fps}`] * share.mult, fps: share.fps, scale: Math.max(1, srcH / share.h), active: true };
  const fps = Math.min(share.fps, p.fps === 30 ? 30 : 60);
  return { rate: fps > 30 ? 3.5e6 : 2e6, fps, scale: Math.max(1, srcH / PIP_H), active: p.mode !== 'off' };
}
function applyQuality(p) {
  if (!share) return;
  const s = p.pc.getSenders().find((x) => x.track && x.track.kind === 'video');
  if (!s) return;
  const pr = s.getParameters();
  if (!pr.encodings || !pr.encodings.length) return;
  const t = target(p);
  Object.assign(pr.encodings[0], { maxBitrate: t.rate, maxFramerate: t.fps, scaleResolutionDownBy: t.scale, active: t.active });
  s.setParameters(pr).catch((e) => console.warn('화질 변경', e));
}
function sendScreen(peer, mode, fps) {
  const p = newPc('out', peer, rid());
  p.mode = mode; p.fps = fps;
  const t = target(p);
  for (const track of share.stream.getTracks()) {
    const v = track.kind === 'video';
    const tr = p.pc.addTransceiver(track, {
      direction: 'sendonly', streams: [share.stream],
      sendEncodings: [v ? { maxBitrate: t.rate, maxFramerate: t.fps, scaleResolutionDownBy: t.scale, active: t.active } : { maxBitrate: 192000 }],
    });
    if (v) {
      const all = RTCRtpSender.getCapabilities('video').codecs;
      const score = (c) => {
        const m = c.mimeType.split('/')[1].toUpperCase(), f = c.sdpFmtpLine || '';
        if (m !== share.codec) return m === 'H264' ? 5 : ['VP8', 'VP9', 'AV1'].includes(m) ? 6 : 9;
        return m === 'H264' ? (/packetization-mode=1/.test(f) ? 0 : 2) + (/profile-level-id=64/.test(f) ? 0 : 0.5) : 0;
      };
      tr.setCodecPreferences([...all].sort((a, b) => score(a) - score(b)));
    }
  }
  offer(p, 'scr');
}
const quality = () => (P.q.q || '1080,60').split(',').map(Number);
const chosen = () => [document.querySelector('[name=sH]:checked').value, document.querySelector('[name=sF]:checked').value].map(Number);
let picked = null;
const SHARE_FULL = '화면 공유는 동시에 2명까지 할 수 있습니다. 한 명이 끝내면 다시 눌러 주세요.';
const shareFull = () => users.filter((u) => u.vc === vc && u.sid !== sid && u.share).length >= 2;
async function openShare() {
  if (share) return stopShare();
  if (shareFull()) return toast(SHARE_FULL, 5000);
  picked = null; $('srcs').replaceChildren(); $('srcs').hidden = !desktop;
  const [h0, f0] = quality();
  for (const x of document.querySelectorAll('[name=sH]')) x.checked = x.value === String(h0);
  for (const x of document.querySelectorAll('[name=sF]')) x.checked = x.value === String(f0);
  drawSounds();
  shareHint(); $('dShare').showModal();
  if (!desktop) return;
  const list = await desktop.sources();
  $('srcs').replaceChildren(...list.sort((a, b) => b.screen - a.screen).map((s, i) => {
    const name = s.screen ? `화면 ${list.filter((x) => x.screen).length > 1 ? i + 1 : '전체'}` : s.name;
    const b = el('button', { type: 'button', title: name }, el('img', { src: s.thumb, alt: '' }), el('span', { textContent: name }));
    b.onclick = () => { picked = s.id; for (const x of $('srcs').children) x.classList.toggle('sel', x === b); };
    if (i === 0) { picked = s.id; b.classList.add('sel'); }
    return b;
  }));
}
/* 보낼 소리. out: 프로그램들이 내는 소리만 모아 보낸다(마이크를 되울리는 소리는 빠진다), all: PC에서 나는 소리 전부 */
const canOut = !!desktop && desktop.winBuild >= 22000;
function drawSounds() {
  $('sA').replaceChildren(...[canOut && ['out', '출력 소리만'], ['all', 'PC 전체 소리'], ['none', '소리 없음']].filter(Boolean).map(([value, textContent]) => el('option', { value, textContent })));
  $('sA').value = P.q.a === false ? 'none' : canOut && P.q.snd !== 'all' ? 'out' : 'all'; soundHint();
}
function soundHint() {
  $('aHint').textContent = { out: '게임, 영상, 음악 소리를 보냅니다. 내 마이크 소리는 섞이지 않습니다.', all: canOut ? 'PC가 되울리는 내 마이크 소리까지 들어가 목소리가 두 번 들릴 수 있습니다.' : 'PC에서 나는 소리를 모두 보냅니다.', none: '화면만 보냅니다.' }[$('sA').value];
}
let mix = null; // {c, d, apps: pid -> {a, n}, want, busy}
async function startMix() {
  const c = new AudioContext({ sampleRate: 48000 }), m = mix = { c, d: c.createMediaStreamDestination(), apps: new Map(), want: [], busy: false };
  c.resume().catch(() => {});
  if (!(await desktop.sounds(true).catch(() => false))) { if (mix === m) stopMix(); return null; }
  return m.d.stream.getAudioTracks()[0];
}
function stopMix() {
  if (!mix) return;
  const m = mix; mix = null; desktop.sounds(false).catch(() => {});
  for (const x of m.apps.values()) if (x) x.a.stop();
  m.c.close().catch(() => {});
}
async function syncMix(m) { // 새로 켠 게임은 더하고, 꺼진 프로그램은 뺀다
  if (m.busy) return;
  m.busy = true;
  while (mix === m) {
    for (const [pid, x] of m.apps) if (!m.want.includes(pid)) { if (x) { x.n.disconnect(); x.a.stop(); } m.apps.delete(pid); }
    const next = m.want.find((p) => !m.apps.has(p));
    if (next === undefined) break;
    m.apps.set(next, null);
    try { await desktop.grab(next); } catch (e) { console.warn('프로그램 소리', next, e); }
  }
  m.busy = false;
}
async function grabApp(pid) { // main.js 가 부른다
  const m = mix;
  if (!m) return;
  const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 }, systemAudio: 'include' });
  for (const t of s.getVideoTracks()) t.stop();
  const a = s.getAudioTracks()[0];
  if (!a) return;
  if (mix !== m || !m.apps.has(pid)) return a.stop();
  const n = m.c.createMediaStreamSource(new MediaStream([a]));
  n.connect(m.d); m.apps.set(pid, { a, n });
}
if (desktop) desktop.onSounds((list) => { if (mix) { mix.want = list; syncMix(mix); } });$('sA').onchange = () => { soundHint(); shareHint(); };
function shareHint() {
  const mb = Math.round(RATE[chosen().join()] * (P.q.b || 1) / 1e6 * 10) / 10;
  let t = `크게 보는 친구 한 명당 업로드 최대 ${mb}Mbps`;
  if ($('sA').value === 'all' && desktop && desktop.winBuild < 22000) t += '. Windows 10에서는 친구들 목소리가 공유 소리에 섞여 되돌아갈 수 있습니다.';
  $('sHint').textContent = t;
}
async function startShare() {
  if (desktop && !picked) return toast('공유할 화면을 골라 주세요.');
  const [h, fps] = chosen(), snd = $('sA').value, wantA = snd === 'all';
  P.q.q = `${h},${fps}`; P.q.a = snd !== 'none'; if (P.q.a) P.q.snd = snd; save();
  $('dShare').close();
  let stream;
  try {
    if (desktop && !(await desktop.pick(picked, wantA))) throw new Error('선택한 창이 사라졌습니다');
    // 윈도우 타이머가 15.6ms 단위라 fps 그대로 요청하면 절반만 찍힌다. 두 배로 요청하고 보낼 때 fps 로 맞춘다
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: fps * 2, max: fps * 2 }, width: { max: Math.round(h * 16 / 9) }, height: { max: h } },
      audio: wantA ? { restrictOwnAudio: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 } : false,
      systemAudio: 'include',
    });
  } catch (e) { return e.name === 'NotAllowedError' && !desktop ? null : toast('화면공유를 시작하지 못했습니다: ' + e.message, 6000); }
  if (!vc) return stream.getTracks().forEach((t) => t.stop());
  if (shareFull()) { stream.getTracks().forEach((t) => t.stop()); return toast(SHARE_FULL, 5000); }
  if (snd === 'out') {
    const t = await startMix();
    if (!vc) { stopMix(); return stream.getTracks().forEach((x) => x.stop()); }
    if (t) stream.addTrack(t); else toast('출력 소리를 잡지 못해 화면만 보냅니다. 보낼 소리에서 PC 전체 소리를 골라 다시 공유해 보세요.', 8000);
  }
  const v = stream.getVideoTracks()[0], a = stream.getAudioTracks()[0];
  v.contentHint = fps >= 60 ? 'motion' : 'detail';
  if (a) { a.contentHint = 'music'; if (desktop && wantA && a.getSettings().restrictOwnAudio === false) toast('이 PC에서는 친구들 목소리도 공유 소리에 섞입니다.', 6000); }
  else if (wantA) toast('소리는 공유되지 않고 화면만 공유됩니다.');
  share = { stream, h, fps, codec: P.q.c || 'H264', mult: Number(P.q.b || 1), label: `${h}p ${fps}프레임` };
  v.onended = stopShare; viewers.clear(); sound('live');
  sendVoice(); renderAll();
}
function stopShare() {
  if (!share) return;
  const s = share; share = null; viewers.clear(); stopMix();
  s.stream.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  for (const p of [...pcs.values()]) if (p.kind === 'out') closePc(p, true, true);
  sendVoice(); renderAll();
}

/* ---------- 화면공유: 보는 쪽 ---------- */
function watch(s) { if (!watching.has(s)) { watching.set(s, { mode: 'full', stream: null }); syncPeers(); renderStage(); } }
function unwatch(s) {
  if (!watching.has(s)) return;
  if (pip && pip.sid === s) closePip();
  const p = find('in', s);
  if (p) { sig(s, { watch: false }); closePc(p); }
  watching.delete(s); renderStage();
}
function show(...ids) { // 이 사람들 화면만 크게 본다. PIP로 보던 다른 화면은 그대로 둔다
  for (const s of ids) if (pip && pip.sid === s) closePip(); else watch(s);
  for (const [s, w] of [...watching]) if (!ids.includes(s) && w.mode === 'full') unwatch(s);
}
function setMode(s, mode) {
  const w = watching.get(s);
  if (!w || w.mode === mode) return;
  w.mode = mode; sig(s, { quality: mode, fps: P.pip.fps }); renderStage();
}

/* ---------- PIP: 다른 창 위에 뜨는 작은 창. 끌어서 옮기고, 테두리로 크기를 바꾸고, 더블클릭하면 전체화면 ---------- */
let pip = null;
const pipOpts = () => ({ corner: P.pip.corner, size: P.pip.size, op: P.pip.op, bounds: P.pip.bounds });
async function openPip(s) {
  if (pip) closePip();
  const w = watching.get(s);
  if (!w || !w.stream) return;
  let win;
  try {
    if (desktop) { await desktop.pipPrepare(pipOpts()); win = window.open('about:blank', 'pip'); }
    else if (window.documentPictureInPicture) win = await documentPictureInPicture.requestWindow({ width: 480, height: 270 });
    else win = window.open('about:blank', 'pip', 'width=480,height=270');
  } catch { win = null; }
  if (!win) return toast('PIP 창을 열지 못했습니다.');
  const d = win.document, video = d.createElement('video'), tip = d.createElement('div');
  d.title = '황스코드 PIP';
  Object.assign(d.documentElement.style, { height: '100%', background: '#000' });
  Object.assign(d.body.style, { margin: 0, height: '100%', overflow: 'hidden', background: '#000' });
  Object.assign(video.style, { width: '100%', height: '100%', objectFit: 'contain', display: 'block' });
  Object.assign(tip.style, { position: 'fixed', left: '50%', bottom: '14px', transform: 'translateX(-50%)', display: 'none', color: '#07110e', background: '#6ff0c8', padding: '6px 12px', borderRadius: '6px', font: '700 13px "Malgun Gothic",sans-serif', whiteSpace: 'nowrap', pointerEvents: 'none' });
  video.muted = true; video.autoplay = true; video.srcObject = w.stream;
  const fps = d.createElement('div');
  Object.assign(fps.style, { position: 'fixed', left: '10px', top: '10px', color: '#6ff0c8', font: '900 26px/1 "Segoe UI Black","Arial Black",sans-serif', textShadow: '0 0 3px #07110e,0 1px 6px #07110e', pointerEvents: 'none', userSelect: 'none' });
  fps.hidden = true;
  d.body.replaceChildren(video, tip, fps); pipVolume(d, s);
  pip = { sid: s, win, video, tip, fps, full: false };
  const me = pip;
  if (desktop) pipMouse(d);
  video.onresize = () => { if (desktop && video.videoWidth) desktop.pipAspect(video.videoWidth / video.videoHeight); };
  win.addEventListener('pagehide', () => { if (pip === me) { pip = null; setMode(s, 'full'); } });
  video.play().catch(() => {});
  setMode(s, 'pip');
}
function pipMouse(d) { // 가운데를 끌면 옮기고, 테두리를 끌면 크기를 바꾼다
  let from = null, moved = false;
  const edge = (e) => { // 테두리 8픽셀 안쪽: n 위, s 아래, w 왼쪽, e 오른쪽
    if (!pip || pip.full) return '';
    const w = pip.win.innerWidth, h = pip.win.innerHeight, near = (v) => v < 8, c = (v) => v < 18; // 모서리는 조금 넓게 잡는다
    let y = near(e.clientY) ? 'n' : near(h - e.clientY) ? 's' : '', x = near(e.clientX) ? 'w' : near(w - e.clientX) ? 'e' : '';
    if (y && !x) x = c(e.clientX) ? 'w' : c(w - e.clientX) ? 'e' : ''; else if (x && !y) y = c(e.clientY) ? 'n' : c(h - e.clientY) ? 's' : '';
    return y + x;
  };
  d.body.style.userSelect = 'none';
  d.onpointerdown = (e) => {
    if (e.button || !pip || pip.full || e.target.closest('.vol,.shut')) return;
    from = { x: e.screenX, y: e.screenY }; moved = !!edge(e); d.body.setPointerCapture(e.pointerId); desktop.pipDrag('start', edge(e));
  };
  d.onpointermove = (e) => {
    if (!from) { const g = e.target.closest('.vol,.shut') ? '' : edge(e); d.body.style.cursor = g ? g + '-resize' : 'default'; return; }
    moved ||= Math.hypot(e.screenX - from.x, e.screenY - from.y) >= 4; // 더블클릭하다 살짝 밀린 것은 무시
    if (moved) desktop.pipDrag('move');
  };
  d.onpointerup = d.onpointercancel = d.onlostpointercapture = () => { if (from && moved) desktop.pipDrag('end'); from = null; };
  d.ondblclick = (e) => { if (pip && !e.target.closest('.vol,.shut')) desktop.pipFull(!pip.full); };
  d.onkeydown = (e) => { if (e.key === 'Escape' && pip && pip.full) desktop.pipFull(false); };
}
function pipVolume(d, s) { // 마우스를 올리면 오른쪽에 뜨는 X(PIP만 닫기)와 세로 볼륨 바. 볼륨은 큰 화면의 '게임 소리' 와 같은 값이다
  const shut = d.createElement('button');
  Object.assign(shut, { type: 'button', className: 'shut', title: 'PIP 닫기', ariaLabel: 'PIP 닫기', onclick: closePip });
  shut.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  Object.assign(shut.style, { position: 'fixed', right: '18px', top: '8px', width: '32px', height: '32px', padding: 0, border: 0, display: 'grid', placeContent: 'center', borderRadius: '10px', background: '#07110ed9', color: '#edf4f1', opacity: 0, pointerEvents: 'none', transition: 'opacity .15s,background .15s,color .15s', cursor: 'pointer' });
  shut.onpointerenter = () => Object.assign(shut.style, { background: '#ff8a73', color: '#07110e' });
  shut.onpointerleave = () => Object.assign(shut.style, { background: '#07110ed9', color: '#edf4f1' });
  d.body.append(shut);
  const u = userOf(s), id = u ? u.uid : '', box = d.createElement('div'), r = d.createElement('input'), n = d.createElement('span'), rail = d.createElement('div'), tick = d.createElement('div');
  box.className = 'vol';
  Object.assign(box.style, { position: 'fixed', right: '14px', top: '46px', bottom: '8px', margin: 'auto 0', height: 'min(190px, calc(100vh - 54px))', width: '40px', boxSizing: 'border-box', padding: '10px 0 7px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '6px', borderRadius: '10px', background: '#07110ed9', opacity: 0, pointerEvents: 'none', transition: 'opacity .15s', cursor: 'default' });
  Object.assign(r, { type: 'range', min: 0, max: volMax(P.svols), ariaLabel: '볼륨' }); notch(r);
  Object.assign(rail.style, { position: 'relative', flex: 1, minHeight: 0, width: '26px' });
  Object.assign(tick.style, { position: 'absolute', left: 0, right: 0, top: 'calc(50% - 1px)', height: '2px', borderRadius: '1px', background: '#edf4f1' });
  Object.assign(r.style, { position: 'absolute', left: '4px', top: 0, writingMode: 'vertical-lr', direction: 'rtl', width: '18px', height: '100%', margin: 0, accentColor: '#6ff0c8', cursor: 'pointer' });
  Object.assign(n.style, { color: '#edf4f1', font: '700 12px "Malgun Gothic",sans-serif', userSelect: 'none' });
  rail.append(tick, r); box.append(rail, n); d.body.append(box);
  const draw = () => { n.textContent = r.value; };
  let timer, held = false;
  const show = (on) => { for (const x of [box, shut]) { x.style.opacity = on ? 1 : 0; x.style.pointerEvents = on ? 'auto' : 'none'; } };
  const wake = () => {
    if (box.style.opacity !== '1') { r.value = volOf(P.svols, id); draw(); show(true); }
    clearTimeout(timer); timer = setTimeout(() => { if (!held) show(false); }, 2000); // 가만히 두면 사라진다
  };
  d.addEventListener('pointermove', wake);
  d.documentElement.addEventListener('pointerleave', () => { if (!held) show(false); });
  r.onpointerdown = () => { held = true; };
  r.onpointerup = r.onpointercancel = r.onlostpointercapture = () => { held = false; wake(); };
  r.oninput = () => {
    P.svols[id] = Number(r.value); draw(); save(); applyAllAudio();
    const o = tiles.get(s)?.n.querySelector('.vol'); if (o) { o.querySelector('input').value = r.value; o.querySelector('.pct').textContent = r.value + '%'; }
  };
}
let tipTimer;
function pipTip(t) { pip.tip.textContent = t; pip.tip.style.display = 'block'; clearTimeout(tipTimer); tipTimer = setTimeout(() => { if (pip) pip.tip.style.display = 'none'; }, 2200); }
function closePip() {
  if (!pip) return;
  const { win, sid: s } = pip; pip = null;
  try { win.close(); } catch {}
  setMode(s, 'full');
}
if (desktop) desktop.onPip((type, v) => {
  if (type === 'bounds') { P.pip.bounds = v; P.pip.size = 'free'; save(); } // 바꾼 크기는 다음에도 쓴다. 위치는 설정한 곳에서 다시 시작한다
  if (!pip) return;
  if (type === 'visible') setMode(pip.sid, v ? 'pip' : 'off');
  if (type === 'lock') pipTip(v ? '고정했습니다. 클릭이 뒤로 통과합니다' : '고정을 풀었습니다');
  if (type === 'full') { pip.full = v; sig(pip.sid, { quality: v ? 'full' : 'pip', fps: P.pip.fps }); } // 전체화면일 때는 원래 화질로 받는다
});

/* ---------- 게임 위에 말하는 사람 표시 ---------- */
let over = null;
async function openOverlay() {
  if (!desktop || !P.over || over || !vc) return;
  await desktop.overPrepare(P.overAt);
  const win = window.open('about:blank', 'overlay');
  if (!win) return;
  const box = win.document.createElement('div');
  Object.assign(win.document.body.style, { margin: 0, overflow: 'hidden', background: 'transparent' });
  Object.assign(box.style, { display: 'flex', flexDirection: 'column', gap: '4px', boxSizing: 'border-box', alignItems: P.overAt[1] === 'r' ? 'flex-end' : 'flex-start', justifyContent: P.overAt[0] === 'b' ? 'flex-end' : 'flex-start', height: '100vh', transition: 'padding-top .3s' });
  win.document.body.replaceChildren(box);
  over = { win, box, key: '' }; popRoom();
}
function closeOverlay() { if (over) { try { over.win.close(); } catch {} over = null; } }
function drawOverlay(names) {
  const key = names.join('\n');
  if (!over || over.key === key) return;
  over.key = key;
  over.box.replaceChildren(...names.map((n) => {
    const d = over.win.document.createElement('div');
    Object.assign(d.style, { background: '#07110ee6', color: '#6ff0c8', font: '700 15px "Malgun Gothic",sans-serif', padding: '4px 12px', borderRadius: '6px', maxWidth: '200px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', boxSizing: 'border-box' });
    d.textContent = n; return d;
  }));
}

/* ---------- 채팅 ---------- */
const putFile = async (id, blob) => {
  const r = await fetch(`${base}/files/${id}`, { method: 'PUT', headers: { Authorization: 'Bearer ' + token }, body: blob });
  if (!r.ok) throw new Error('업로드 실패 ' + r.status);
};
async function sendFiles(files) {
  const ch = curCh;
  for (const f of files) {
    if (f.size > maxFile) { toast(`${f.name}: 25MB보다 큰 파일은 보낼 수 없습니다.`); continue; }
    toast(`${f.name} 보내는 중`, 60000);
    try {
      const buf = await f.arrayBuffer();
      const id = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
      const blob = new Blob([buf]);
      await putFile(id, blob);
      await dbDo('files', 'readwrite', (s) => s.put({ id, blob }));
      send({ t: 'msg', ch, text: '', file: { id, name: f.name || '붙여넣은 이미지.png', size: f.size, mime: f.type } });
      toast(`${f.name} 보냈습니다`, 1500);
    } catch { toast(`${f.name}을(를) 보내지 못했습니다. 연결을 확인하고 다시 시도해 주세요.`); }
  }
}
async function getFile(id) {
  const c = await dbDo('files', 'readonly', (s) => s.get(id));
  if (c) return c.blob;
  const r = await fetch(`${base}/files/${id}`, { headers: { Authorization: 'Bearer ' + token } });
  if (!r.ok) throw new Error(r.status);
  const blob = await r.blob();
  dbDo('files', 'readwrite', (s) => s.put({ id, blob }));
  return blob;
}
const IMG = /^image\/(png|jpeg|gif|webp)$/;
const urls = new Map();
const fileUrl = (f) => { if (!urls.has(f.id)) { const p = getFile(f.id).then((b) => URL.createObjectURL(new Blob([b], { type: IMG.test(f.mime) ? f.mime : 'application/octet-stream' }))); p.catch(() => urls.delete(f.id)); urls.set(f.id, p); } return urls.get(f.id); };
const fsize = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB');
async function download(f) {
  try { el('a', { href: await fileUrl(f), download: f.name }).click(); }
  catch { toast('서버와 이 PC에 파일이 남아 있지 않습니다. 보낸 친구가 접속하면 다시 시도해 보세요.', 5000); }
}
function fileView(f) {
  const btn = () => { const b = el('button', { type: 'button', className: 'f', textContent: `${f.name} · ${fsize(f.size)} 받기` }); b.onclick = () => download(f); return b; };
  if (!IMG.test(f.mime)) return btn();
  const img = el('img', { alt: f.name });
  const stick = nearEnd();
  img.onload = () => { if (stick) toEnd(); };
  img.onclick = () => {
    const d = el('dialog', { id: 'view' }, el('img', { src: img.src, alt: f.name }));
    d.onclick = () => d.close(); d.onclose = () => d.remove(); document.body.append(d); d.showModal();
  };
  fileUrl(f).then((u) => { img.src = u; }).catch(() => img.replaceWith(btn()));
  return img;
}
function linkify(text) {
  return text.split(/(https?:\/\/[^\s<>"]+)/g).map((s, i) => (i % 2 ? el('a', { href: s, target: '_blank', rel: 'noopener noreferrer', textContent: s }) : s));
}
const nearEnd = () => { const m = $('msgs'); return m.scrollHeight - m.scrollTop - m.clientHeight < 80; };
const toEnd = () => { $('msgs').scrollTop = $('msgs').scrollHeight; };
const inCh = (id) => [...evs.values()].filter((e) => e.type === 'msg' && e.data.ch === id).sort((a, b) => a.ts - b.ts);

/* 프로필: 이름 첫 글자 + 사람마다 다른 색. 한 번 정한 색은 이 PC에 기억한다 */
// 프로필 색: 민트와 어울리는 연두, 청록, 하늘, 라벤더. 나란히 배정되는 색끼리는 멀게 놓았다
const COLORS = ['#6FF0C8', '#5E9AE7', '#C9F476', '#2BB1AA', '#D7BDF8', '#55C975', '#98EFF7', '#9B90EA', '#D0FAE6', '#81D3FD'];
function colorOf(id) {
  if (P.cols[id] == null) {
    let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    const n = COLORS.length, used = new Set(Object.values(P.cols));
    let i = h % n; for (let k = 0; k < n; k++) if (!used.has((h + k) % n)) { i = (h + k) % n; break; } // 안 쓴 색부터
    P.cols[id] = i; save();
  }
  return COLORS[P.cols[id] % COLORS.length];
}
function avatar(id, name) {
  const n = el('span', { className: 'av', textContent: [...name][0] || '?', ariaHidden: 'true' });
  n.style.background = colorOf(id);
  const src = id === uid ? P.pic : picUrl(id);
  if (src) n.append(el('img', { src, alt: '' }));
  return n;
}
const picSrc = new Map(), picBad = new Map();
function picUrl(id) { // 받아 둔 사진 주소. 아직 없으면 받아서 다시 그린다
  const f = pics.get(id);
  if (!f) return '';
  if (picSrc.has(f.id)) return picSrc.get(f.id);
  if (Date.now() - (picBad.get(f.id) || 0) > 60e3) {
    picBad.set(f.id, Date.now());
    fileUrl(f).then((u) => { picSrc.set(f.id, u); renderAll(); }).catch(() => {});
  }
  return '';
}
/* 내 사진은 이 PC에 두고, 서버에 있는 것과 다르면 맞춘다 (다른 서버로 옮겨도 따라간다) */
async function syncPic() {
  const now = pics.get(uid);
  if (!P.pic) { if (now) send({ t: 'pic', id: null }); return; }
  const buf = Uint8Array.from(atob(P.pic.split(',')[1]), (c) => c.charCodeAt(0));
  const id = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (now && now.id === id) return;
  const blob = new Blob([buf]);
  await putFile(id, blob);
  await dbDo('files', 'readwrite', (s) => s.put({ id, blob }));
  send({ t: 'pic', id });
}
async function setPic(file) { // 가운데를 정사각형으로 잘라 작게 줄인다
  if (file) {
    let b;
    try { b = await createImageBitmap(file); } catch { return toast('이 사진은 열 수 없습니다. PNG나 JPG로 골라 주세요.'); }
    const c = el('canvas', { width: 192, height: 192 }), g = c.getContext('2d'), z = Math.min(b.width, b.height);
    g.fillStyle = '#fff'; g.fillRect(0, 0, 192, 192); g.imageSmoothingQuality = 'high';
    g.drawImage(b, (b.width - z) / 2, (b.height - z) / 2, z, z, 0, 0, 192, 192); b.close();
    P.pic = c.toDataURL('image/jpeg', 0.88);
  } else P.pic = '';
  save(); drawMe(); renderAll();
  try { await syncPic(); } catch { toast('사진을 서버에 올리지 못했습니다. 다시 접속하면 자동으로 올립니다.', 5000); }
}
function drawMe() { $('meAv').replaceChildren(avatar(uid, P.name || '?')); $('meName').textContent = P.name; $('oPicDel').hidden = !P.pic; }
/* 설정의 선택 버튼: 숨겨 둔 select 를 버튼으로 보여 준다. spot 은 화면 모서리를 직접 찍는 모양 */
function drawPicks() {
  for (const box of document.querySelectorAll('#setBody [data-for]')) {
    const s = $(box.dataset.for), at = [...box.querySelectorAll('button')].indexOf(document.activeElement);
    const btn = (o, corner) => {
      const b = el('button', { type: 'button', title: o.textContent, disabled: o.disabled, className: corner ? o.value : '' }, corner ? el('i') : o.textContent);
      if (corner) b.ariaLabel = o.textContent;
      b.ariaPressed = String(o.value === s.value);
      b.onclick = () => { s.value = o.value; s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change')); drawPicks(); };
      return b;
    };
    const opts = [...s.options].filter((o) => o.value !== 'free' || s.value === 'free'), isC = (o) => /^[tb][lr]$/.test(o.value);
    if (box.classList.contains('spot')) box.replaceChildren(el('div', { className: 'scr' }, ...opts.filter(isC).map((o) => btn(o, true))), ...opts.filter((o) => !isC(o)).map((o) => btn(o)));
    else box.replaceChildren(...opts.map((o) => btn(o)));
    if (at >= 0) box.querySelectorAll('button')[at]?.focus();
  }
}
const dayOf = (ts) => new Date(ts).toDateString(), minOf = (ts) => Math.floor(ts / 60e3);

function renderMsgs(force) {
  const c = chans.get(curCh);
  if (!c) return;
  const stick = force || nearEnd();
  $('chHead').textContent = c.name; $('text').placeholder = `${c.name}에 메시지 보내기`;
  const all = inCh(curCh), out = [];
  if (all.length > limit) { const b = el('button', { type: 'button', textContent: '이전 대화 더 보기' }); b.onclick = () => { limit += 200; const h = $('msgs').scrollHeight; renderMsgs(); $('msgs').scrollTop = $('msgs').scrollHeight - h; }; out.push(b); }
  if (!all.length) out.push(el('p', { className: 'empty', textContent: '아직 대화가 없습니다. 첫 메시지를 남겨 보세요.' }));
  const list = all.slice(-limit);
  list.forEach((e, i) => { // 카톡처럼 친구는 왼쪽(프로필, 이름), 나는 오른쪽
    const prev = list[i - 1], next = list[i + 1], me = e.uid === uid;
    const newDay = !prev || dayOf(prev.ts) !== dayOf(e.ts);
    const first = newDay || prev.uid !== e.uid || e.ts - prev.ts > 5 * 60e3;
    if (newDay) out.push(el('div', { className: 'day' }, el('span', { textContent: new Date(e.ts).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }) })));
    if (e.data.notice) { // 공지: 프로필과 이름 없이 가운데에
      const [head, ...rest] = e.data.text.split('\n');
      return out.push(el('div', { className: 'notice' }, el('b', { textContent: head }), ...rest.map((x) => {
        const at = x.indexOf(SET_APP); if (at < 0) return el('p', { textContent: x });
        const go = el('button', { type: 'button', className: 'link', textContent: '여기' }); go.onclick = async () => { setAt = 'app'; await openSettings(); $('oUp').click(); };
        return el('p', {}, x.slice(0, at), go, x.slice(at + SET_APP.length));
      })));
    }
    const last = !next || next.uid !== e.uid || minOf(next.ts) !== minOf(e.ts); // 같은 시각에 이어 보낸 것은 마지막에만 시간을 적는다
    const time = last && el('time', { textContent: new Date(e.ts).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' }) });
    const body = el('div', { className: 'k' }, e.data.text && el('div', { className: 'b' }, ...linkify(e.data.text)), e.data.file && fileView(e.data.file));
    const n = el('div', { className: 'm' + (first ? ' first' : '') + (me ? ' me' : '') });
    if (me) {
      const x = el('button', { type: 'button', className: 'x', textContent: '삭제' }); x.onclick = () => send({ t: 'del', id: e.id });
      n.append(el('div', { className: 'ln' }, x, time, body));
    } else n.append(first ? avatar(e.uid, e.name) : el('span', { className: 'av none' }), el('div', { className: 'c' }, first && el('div', { className: 'h', textContent: e.name }), el('div', { className: 'ln' }, body, time)));
    out.push(n);
  });
  $('msgs').replaceChildren(...out);
  if (stick) toEnd();
  if (all.length && document.hasFocus()) { P.read[curCh] = all.at(-1).ts; save(); }
}

const SET_APP = '설정 → 앱'; // 공지의 이 글자를 "여기" 로 바꿔 보여 준다. 누르면 그 화면을 열고 업데이트 확인까지 누른다. 서버가 보내는 글은 예전 버전을 위해 그대로 둔다

/* ---------- 왼쪽 목록 ---------- */
let sideLate = false;
function renderSide() {
  const add = el('button', { type: 'button', textContent: '＋', title: '음성방 만들기', ariaLabel: '음성방 만들기' });
  add.onclick = () => chanDialog(null, 'voice');
  const list = [el('div', { className: 'sec' }, '음성방', add)];
  for (const c of chans.values()) { // 채팅은 하나만 쓰므로 목록에는 음성방만 보인다
    if (c.kind !== 'voice') continue;
    const on = c.id === vc, n = users.filter((u) => u.vc === c.id);
    const call = !vc && n.length > 0; // 나는 밖에 있고 친구가 안에 있는 방
    const go = el('button', { type: 'button', className: 'go' }, el('span', { className: 'nm', textContent: c.name }), n.length > 0 && el('span', { className: 'cnt', textContent: `${n.length}명` }), call && el('span', { className: 'in', textContent: '들어가기' }));
    if (n.length) go.title = n.map((u) => u.name).join(', ');
    go.onclick = () => joinVoice(c.id);
    const ed = el('button', { type: 'button', className: 'ed', textContent: '수정', ariaLabel: `${c.name} 수정` });
    ed.onclick = () => chanDialog(c);
    const row = el('div', { className: 'ch voice' + (on ? ' on' : call ? ' call' : '') }, go, ed);
    if (call) row.style.animationDelay = -(performance.now() % 3200) + 'ms'; // 목록을 다시 그려도 빛이 끊기지 않게 이어 간다
    list.push(row, ...n.map((u) => member(u, on)));
  }
  const idle = users.filter((u) => !u.vc); // 접속만 하고 음성방에는 없는 친구
  if (idle.length) list.push(el('div', { className: 'sec' }, `접속 중 ${idle.length}명`), ...idle.map((u) => member(u, false)));
  sideLate = !!dragged && $('side').contains(dragged); // 음량을 끄는 중에는 다시 그리지 않고, 놓은 뒤에 그린다
  if (!sideLate) $('side').replaceChildren(...list);
  $('bJoin').hidden = !!vc;
  for (const id of ['bShare', 'bLeave']) $(id).hidden = !vc;
  $('bShare').textContent = share ? '공유 중지' : '내 화면 공유';
}
const ICON = {
  mic: '<path d="M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/>',
  head: '<path d="M4 17v-4a8 8 0 0 1 16 0v4"/><path d="M4 14h3v6H5a1 1 0 0 1-1-1zM20 14h-3v6h2a1 1 0 0 0 1-1z"/>',
};
function iconBtn(kind, off, title, fn) { // 꺼져 있으면 빨간색에 짝대기가 그어진다. fn 이 없으면 보기만 하는 표시(친구)
  const b = fn ? el('button', { type: 'button', className: 'ic', title, ariaLabel: title }) : el('span', { className: 'ic see', role: 'img', title, ariaLabel: title });
  b.classList.toggle('cut', off);
  b.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[kind]}${off ? '<path d="M3 3l18 18"/>' : ''}</svg>`;
  if (fn) b.onclick = fn;
  return b;
}
function member(u, on) { // 음성방 이름 밑에 뜨는 한 사람. on: 내가 들어가 있는 방
  const me = u.sid === sid, p = on && !me ? find('voice', u.sid) : null;
  if (me && on) u = { ...u, mute, deaf }; // 내 상태는 서버를 기다리지 않고 바로 보여 준다
  const wait = on && !me && (!p || p.pc.connectionState !== 'connected');
  const st = wait ? '연결 중' : u.deaf ? '소리 꺼짐' : u.mute ? '마이크 꺼짐' : u.share ? '화면 공유 중' : '';
  const n = el('div', { className: 'mem' + (u.mute || u.deaf ? ' off' : '') + (wait ? ' wait' : '') },
    el('div', { className: 'l' }, avatar(u.uid, u.name),
      el('span', { className: 'nm', textContent: u.name + (me ? ' (나)' : ''), title: u.name }),
      p && !wait && el('span', { className: 'ms', textContent: p.rtt != null ? `${p.rtt}ms` : '', title: '친구 PC까지 다녀오는 시간' }),
      me && on && iconBtn('mic', mute || deaf, mute || deaf ? '마이크 켜기' : '마이크 끄기', toggleMute),
      me && on && iconBtn('head', deaf, deaf ? '소리 켜기' : '소리 끄기', toggleDeaf),
      !me && u.vc && iconBtn('mic', u.mute || u.deaf, u.mute || u.deaf ? '마이크 꺼짐' : '마이크 켜짐'),
      !me && u.vc && iconBtn('head', u.deaf, u.deaf ? '소리 꺼짐' : '소리 켜짐')),
    st && el('div', { className: 'st', textContent: st }),
    on && !me && volume(P.vols, u, '음량'));
  n.dataset.sid = u.sid; return n;
}
async function invite() {
  try { await navigator.clipboard.writeText(base); toast('링크 주소를 복사했습니다. 비밀번호 4자리는 따로 알려 주세요.', 5000); } catch { toast('복사하지 못했습니다'); }
}
function volume(store, u, label) {
  const r = el('input', { type: 'range', min: 0, max: volMax(store), ariaLabel: `${u.name} ${label}` }); notch(r);
  r.value = volOf(store, u.uid);
  const pct = el('span', { className: 'pct', textContent: r.value + '%' });
  r.oninput = () => {
    store[u.uid] = Number(r.value); pct.textContent = r.value + '%';
    save(); applyAllAudio();
  };
  return el('div', { className: store === P.vols ? 'vol x3' : 'vol' }, el('div', { className: 'rail' }, r), pct);
}
let chanEdit = null;
function chanDialog(c, kind) {
  chanEdit = { c, kind };
  $('cTitle').textContent = c ? '방 수정' : kind === 'voice' ? '음성방 만들기' : '채팅방 만들기';
  $('cName').value = c ? c.name : '';
  $('cDel').hidden = !c || [...chans.values()].filter((x) => x.kind === c.kind).length < 2;
  $('dChan').showModal();
}

/* ---------- 공유 화면 영역 ---------- */
const tiles = new Map();
let swKey = '';
function renderSwitch(two, bigs) { // 두 명이 공유할 때: 한 명씩 보기, 동시 시청
  const key = two.length < 2 ? '' : JSON.stringify([two.map((u) => [u.sid, u.name]), bigs]);
  if (key === swKey) return;
  swKey = key; $('stage').querySelector('.sw')?.remove();
  if (!key) return;
  const btn = (txt, fn, cls = '', on) => { const b = el('button', { type: 'button', textContent: txt, className: cls }); if (on !== undefined) b.ariaPressed = String(on); b.onclick = fn; return b; };
  const ids = two.map((u) => u.sid), both = () => show(...ids);
  $('stage').prepend(bigs.length
    ? el('div', { className: 'sw' },
      el('div', { className: 'seg', role: 'group', ariaLabel: '볼 화면' }, ...two.map((u) => btn(u.name, () => show(u.sid), '', bigs.length === 1 && bigs[0] === u.sid)), btn('동시 시청', both, '', bigs.length > 1)),
      bigs.length > 1 && btn('전체화면', () => full($('stage'))), btn('그만 보기', () => { for (const s of bigs) unwatch(s); }))
    : el('div', { className: 'sw duo' }, el('p', { textContent: `${two.map((u) => u.name).join(', ')} 화면을 반반으로 나눠 함께 볼 수 있습니다` }), btn('동시 시청', both, 'primary')));
}
let awake = 0;
$('stage').onpointermove = () => { $('stage').classList.add('awake'); clearTimeout(awake); awake = setTimeout(() => $('stage').classList.remove('awake'), 2000); }; // 동시 시청 전체화면에서 볼륨 줄은 마우스를 움직일 때만
function renderStage() {
  const shares = vc ? users.filter((u) => u.vc === vc && (u.sid === sid ? share : u.share || watching.has(u.sid))) : [];
  const stick = nearEnd();
  $('stage').hidden = !shares.length; 
  const big = shares.some((u) => watching.get(u.sid)?.mode === 'full');
  $('app').classList.toggle('watch', big); $('app').classList.toggle('slim', shares.length > 0 && !big);
  if (stick) toEnd();
  const bigs = shares.filter((u) => watching.get(u.sid)?.mode === 'full').map((u) => u.sid), nBig = bigs.length, two = shares.filter((u) => u.sid !== sid && u.share).slice(0, 2);
  renderSwitch(two, bigs);
  $('stage').classList.toggle('two', two.length > 1); $('stage').classList.toggle('split', nBig > 1);
  if (!shares.length && document.fullscreenElement === $('stage')) document.exitFullscreen();
  $('stage').style.gridTemplateColumns = nBig ? `repeat(${nBig},minmax(0,1fr))` : ''; // 큰 화면은 나란히, 안내 칸은 그 아래 한 줄로
  const keep = new Set(shares.map((u) => u.sid));
  for (const [s, t] of tiles) if (!keep.has(s)) { t.n.remove(); tiles.delete(s); }
  for (const u of shares) {
    const w = watching.get(u.sid);
    const state = u.sid === sid ? 'mine' : !w ? 'idle' : !w.stream ? 'load' : w.mode === 'full' ? 'full' : 'pip' + w.mode;
    let t = tiles.get(u.sid);
    if (!t) { t = { n: el('div', { className: 'tile' }) }; tiles.set(u.sid, t); $('stage').append(t.n); }
    t.n.hidden = state === 'idle' && two.length > 1 && nBig > 0; // 위의 버튼으로 고르므로 안내 칸은 뺀다
    const face = state === 'full' ? '' : `${u.name}|${u.share}|${u.sid === sid ? P.pic.length : picUrl(u.uid)}`; // 사진이 늦게 오거나 화질이 바뀌면 안내 칸을 다시 그린다
    if (t.state === state && t.face === face && t.stream === (w && w.stream)) continue;
    t.state = state; t.face = face; t.stream = w && w.stream; t.st = el('span', { className: 'st' }); t.fps = el('span', { className: 'fps', hidden: true });
    const btn = (txt, fn, cls = '') => { const b = el('button', { type: 'button', textContent: txt, className: cls }); b.onclick = fn; return b; };
    let body, title = `${u.name}의 화면`, sub = '', ctl = [];
    const stop = () => btn('그만 보기', () => unwatch(u.sid));
    if (state === 'mine') { title = '내 화면 공유 중'; ctl = [btn('공유 중지', stopShare, 'leave')]; }
    else if (state === 'idle') { sub = `화면 공유 중 · ${u.share}`; ctl = [btn('화면 보기', () => show(u.sid), 'primary')]; }
    else if (state === 'load') { body = el('div', { className: 'wait', textContent: '화면을 불러오는 중' }); ctl = [stop()]; }
    else if (state === 'full') {
      body = el('video', { autoplay: true, muted: true, playsInline: true }); body.srcObject = w.stream; body.play().catch(() => {});
      body.ondblclick = () => full(t.n);
      ctl = [el('label', {}, el('span', { className: 'solo', textContent: '게임 소리' }), volume(P.svols, u, '게임 소리')), btn('PIP로 보기', () => openPip(u.sid), 'primary solo'), btn('전체화면', () => full(t.n), 'one'), stop()];
      ctl.at(-1).classList.add('solo', 'stop'); // 두 명이 공유할 때는 위의 그만 보기를 쓴다
    } else { sub = state === 'pipoff' ? 'PIP 숨김, 잠시 멈춤' : 'PIP'; ctl = [volume(P.svols, u, '공유 소리'), stop(), btn('크게 보기', closePip, 'primary')]; }
    const large = state === 'full' || state === 'load';
    t.n.className = large ? 'tile' : 'tile card';
    if (large) t.n.replaceChildren(body, t.fps, el('div', { className: 'bar' }, el('b', { textContent: title }), t.st, ...ctl));
    else t.n.replaceChildren(avatar(u.uid, u.name), el('div', { className: 'who2' }, el('b', { textContent: title }), el('p', {}, sub && el('span', { textContent: sub }), t.st)), el('div', { className: 'act' }, ...ctl));
  }
}
const full = (n) => (document.fullscreenElement ? document.exitFullscreen() : n.requestFullscreen());

setInterval(async () => { // 실제로 오가는 화질 표시
  const mine = [];
  for (const p of [...pcs.values()]) {
    const rep = await p.pc.getStats().catch(() => null);
    if (!rep) continue;
    if (p.kind === 'voice') {
      for (const s of rep.values()) if (s.type === 'candidate-pair' && s.nominated && s.currentRoundTripTime != null) {
        p.rtt = Math.max(1, Math.round(s.currentRoundTripTime * 1000));
        const m = $('side').querySelector(`[data-sid="${p.peer}"] .ms`); if (m) m.textContent = `${p.rtt}ms`;
      }
      continue;
    }
    for (const s of rep.values()) {
      if (s.kind !== 'video' || (s.type !== 'outbound-rtp' && s.type !== 'inbound-rtp')) continue;
      const bytes = s.bytesSent ?? s.bytesReceived, o = p.stats;
      const mbps = o.t ? ((bytes - o.b) * 8 / (s.timestamp - o.t) / 1000).toFixed(1) : '0.0';
      p.stats = { b: bytes, t: s.timestamp };
      const codec = rep.get(s.codecId)?.mimeType.split('/')[1] || '';
      p.info = { w: s.frameWidth, h: s.frameHeight, fps: Math.round(s.framesPerSecond || 0), mbps: Number(mbps), codec, impl: s.encoderImplementation || s.decoderImplementation, hw: s.powerEfficientEncoder ?? s.powerEfficientDecoder, limit: s.qualityLimitationReason };
      const line = `${s.frameHeight || 0}p ${p.info.fps}프레임, ${mbps}Mbps`;
      if (p.kind === 'in') {
        const t = tiles.get(p.peer);
        if (t && t.st) t.st.textContent = line;
        for (const n of [t && t.fps, pip && pip.sid === p.peer && pip.fps]) if (n) { n.textContent = p.info.fps; n.hidden = false; }
      }
      else mine.push(`${userOf(p.peer)?.name || ''} ${p.mode === 'off' ? '쉬는 중' : line + ` · ${codec} ${p.info.hw ? '그래픽카드' : 'CPU'}` + (s.qualityLimitationReason === 'cpu' ? ' · PC 성능 부족' : s.qualityLimitationReason === 'bandwidth' ? ' · 인터넷 속도 부족' : '')}`);
    }
  }
  const t = tiles.get(sid);
  if (t && t.st) t.st.textContent = mine.join(' / ') || '아직 보는 사람이 없습니다';
}, 1000);

setInterval(() => { // 말하는 사람 표시
  if ($('dSet').open) {
    $('lv').value = db2(level); $('lv').classList.toggle('low', !gateOpen);
    $('lvAt').textContent = !mic ? '누르면 목소리 크기도 보입니다' : !gateOpen ? '소리가 작아 전달되지 않습니다' : vc && (mute || deaf) ? '마이크가 꺼져 있습니다' : vc ? '친구에게 전달되는 중' : '친구에게 전달될 크기입니다';
  }
  if (!vc) return;
  const talk = new Set();
  if (mic && !mute && !deaf && level > threshold()) talk.add(sid);
  for (const p of pcs.values()) if (p.kind === 'voice') for (const r of p.pc.getReceivers()) if ((r.getSynchronizationSources()[0]?.audioLevel || 0) > 0.012) talk.add(p.peer);
  for (const n of $('side').querySelectorAll('[data-sid]')) n.classList.toggle('talk', talk.has(n.dataset.sid));
  drawOverlay(document.hasFocus() ? [] : users.filter((u) => u.sid !== sid && talk.has(u.sid)).map((u) => u.name)); // 황스코드를 보고 있을 때는 숨긴다
}, 120);

function renderAll(force) { renderMsgs(force); renderSide(); renderStage(); }

/* ---------- 설정 창 ---------- */
async function openSettings() {
  const devs = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  for (const [id, kind, cur] of [['oMic', 'audioinput', P.mic], ['oOut', 'audiooutput', P.out]]) {
    $(id).replaceChildren(el('option', { value: '', textContent: '시스템 기본값' }), ...devs.filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications').map((d, i) => el('option', { value: d.deviceId, textContent: d.label || `장치 ${i + 1}` })));
    $(id).value = cur; if ($(id).selectedIndex < 0) $(id).value = '';
  }
  $('oStrong').disabled = !strongReady(); $('oStrong').textContent = strongReady() ? '강한 소음 제거' : '강한 소음 제거 (준비 중)';
  $('oVoice').value = P.voice; $('oGate').value = P.gate; $('oGateAt').value = P.gateAt; $('oName').value = P.name;
  $('sB').value = P.q.b || '1'; $('sC').value = P.q.c || 'H264'; $('oOver').value = P.over ? P.overAt : ''; $('oKey').value = P.key; $('oAuto').checked = P.auto;
  voiceHint(); $('oCorner').value = P.pip.corner; $('oSize').value = P.pip.size; $('oFps').value = P.pip.fps; $('oOp').value = P.pip.op;
  drawMe(); drawPicks(); setTab(setAt); $('dSet').showModal();
}
let setAt = 'me';
function setTab(t) {
  setAt = t; if (t !== 'voice') hear(false);
  for (const b of document.querySelectorAll('#setNav [data-tab]')) b.ariaSelected = String(b.dataset.tab === t);
  for (const s of document.querySelectorAll('#setBody [data-pane]')) s.hidden = s.dataset.pane !== t;
  $('setBody').scrollTop = 0;
}
for (const b of document.querySelectorAll('#setNav [data-tab]')) b.onclick = () => setTab(b.dataset.tab);
$('oPic').onclick = () => $('picFile').click();
$('picFile').onchange = () => { const f = $('picFile').files[0]; $('picFile').value = ''; if (f) setPic(f); };
$('oPicDel').onclick = () => setPic(null);
$('oMic').onchange = () => { P.mic = $('oMic').value; save(); changeMic(); };
const VOICE = { fast: '가공 없이 바로 보냅니다. 헤드셋을 쓸 때만 켜세요. 스피커를 쓰면 친구에게 자기 목소리가 되돌아 들립니다.', basic: '선풍기 같은 잡음과 울림을 줄입니다.', strong: '키보드 소리까지 줄입니다. 목소리가 0.1초 안쪽으로 조금 늦게 전달됩니다.' };
function voiceHint() { $('vHint').textContent = VOICE[P.voice]; $('gateRow').hidden = P.gate !== 'manual'; }
$('oVoice').onchange = () => { P.voice = $('oVoice').value; save(); voiceHint(); changeMic(); };
$('oGate').onchange = () => { P.gate = $('oGate').value; save(); voiceHint(); if (P.gate !== 'manual') hear(false); };
$('oHear').onclick = () => hear(!hearing);
$('dSet').onclose = () => hear(false);
$('oGateAt').oninput = () => { P.gateAt = Number($('oGateAt').value); save(); };
$('oName').onchange = () => { const n = $('oName').value.trim(); if (!n) return ($('oName').value = P.name); P.name = n; save(); send({ t: 'name', name: n }); drawMe(); };
$('oName').oninput = () => { $('meName').textContent = $('oName').value.trim() || P.name; };
$('sB').onchange = () => { P.q.b = $('sB').value; save(); };
$('sC').onchange = () => { P.q.c = $('sC').value; save(); };
$('oOver').onchange = async () => { P.over = !!$('oOver').value; if (P.over) P.overAt = $('oOver').value; save(); closeOverlay(); setTimeout(openOverlay, 300); };
$('oKey').onchange = () => { P.key = $('oKey').value; save(); setHotkey(); };
$('oAuto').onchange = () => { P.auto = $('oAuto').checked; save(); if (desktop) desktop.autostart(P.auto); };
let upState = '';
function upMsg(state, v) {
  upState = state;
  $('oUpMsg').textContent = { check: '확인하는 중입니다', latest: `최신 버전입니다 (${desktop.version})`, loading: `새 버전(${v})을 받는 중입니다`, ready: `새 버전(${v})이 준비됐습니다`,
    local: '직접 만든 앱이라 확인할 수 없습니다. GitHub Releases에서 받아 설치해 주세요.', fail: '확인하지 못했습니다. 잠시 뒤 다시 눌러 주세요.' }[state] || `지금 버전 ${desktop.version}`;
  if (state === 'check' || state === 'loading') $('oUpMsg').append(el('span', { className: 'dots', ariaHidden: 'true' }, ...'...'.split('').map((textContent) => el('i', { textContent }))));
  $('oUpGo').hidden = state !== 'ready';
}
$('oUp').onclick = async () => {
  if ($('oUp').classList.contains('spin')) return;
  $('oUp').classList.add('spin'); upMsg('check');
  const [r] = await Promise.all([desktop.checkUpdate().catch(() => ({ state: 'fail' })), new Promise((ok) => setTimeout(ok, 700))]); // 적어도 한 바퀴는 돈다
  $('oUp').classList.remove('spin'); if (upState === 'check') upMsg(r.state, r.version);
};
if (desktop) {
  desktop.onMute(() => { if (vc) toggleMute(); });
  // 왼쪽 아래 업데이트 칸: 받는 동안에는 진행률, 다 받으면 다시 시작 / 나중에
  let tries = 0;
  const upBox = (loading, ...text) => { $('upText').replaceChildren(...text); $('upBar').hidden = !loading; $('upBtns').hidden = loading !== false; $('update').hidden = false; };
  desktop.onUpdateProgress((v, n) => { upBox(true, '새 버전 받는 중', el('b', { textContent: n + '%' })); popPct(n); $('upBar').value = n; $('update').title = 'v' + v; });
  desktop.onUpdate((v) => { upBox(false, `새 버전(${v})이 준비됐습니다`); upMsg('ready', v); popReady(); });
  desktop.onAlertAt(popAt);
  desktop.onUpdateError(() => {
    const c = getCard(); if (c) popOut(pops, c);
    if (upState === 'loading') upMsg('fail');
    if ($('upBar').hidden || $('update').hidden) return; // 받던 중이 아니었다
    if (++tries > 5) { $('update').hidden = true; return; }
    upBox(null, '받다가 끊겼습니다. 1분 뒤 다시 받습니다'); $('upBar').hidden = true; setTimeout(() => desktop.checkUpdate().catch(() => {}), 60e3);
  });
  upMsg('');
}
$('upGo').onclick = $('oUpGo').onclick = () => { if (!vc || confirm('통화가 끊깁니다. 지금 다시 시작할까요?')) desktop.install(); };
$('upNo').onclick = () => { $('update').hidden = true; };
$('oOut').onchange = () => { P.out = $('oOut').value; save(); setSpeaker(); applyAllAudio(); };
for (const id of ['oCorner', 'oSize', 'oFps', 'oOp']) $(id).oninput = () => {
  Object.assign(P.pip, { corner: $('oCorner').value, size: $('oSize').value, fps: Number($('oFps').value), op: Number($('oOp').value) }); save();
  if (desktop) desktop.pipSet(pipOpts());
  if (id === 'oFps' && pip) { const w = watching.get(pip.sid); sig(pip.sid, { quality: pip.full ? 'full' : w.mode, fps: P.pip.fps }); }
};
$('oInvite').onclick = invite;
$('oOut2').onclick = () => { if (vc) leaveVoice(); wantOnline = false; P.pass = ''; save(); if (ws) ws.close(); location.reload(); };

/* ---------- 버튼 연결 ---------- */
document.querySelectorAll('[data-close]').forEach((b) => { b.onclick = (e) => { e.preventDefault(); b.closest('dialog').close(); }; });
$('loginForm').onsubmit = (e) => { e.preventDefault(); if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); login(); };
$('inCode').oninput = () => { $('inCode').value = $('inCode').value.replace(/\D/g, ''); };
$('again').onclick = () => { wantOnline = false; if (ws) ws.close(); $('login').classList.remove('busy'); status(''); };
$('bJoin').onclick = () => joinVoice([...chans.values()].find((c) => c.kind === 'voice').id);
$('bLeave').onclick = leaveVoice;
$('bShare').onclick = openShare;
$('bSet').onclick = openSettings;
$('sGo').onclick = startShare;
for (const x of document.querySelectorAll('[name=sH],[name=sF]')) x.onchange = shareHint;
// 닫기(X)를 눌렀을 때 묻는 창
if (desktop) desktop.onAskClose(() => { if (!$('dQuit').open) $('dQuit').showModal(); });
for (const [id, what] of [['qHide', 'hide'], ['qQuit', 'quit']]) $(id).onclick = () => { $('dQuit').close(); desktop.closeAs(what); };
$('chanForm').onsubmit = (e) => { e.preventDefault(); send({ t: 'chan', cid: chanEdit.c ? chanEdit.c.id : undefined, kind: chanEdit.kind, name: $('cName').value }); $('dChan').close(); };
$('cDel').onclick = () => { if (confirm(`"${chanEdit.c.name}" 방을 삭제할까요? 되돌릴 수 없습니다.`)) { send({ t: 'chandel', cid: chanEdit.c.id }); $('dChan').close(); } };
const grow = () => { const t = $('text'); t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; };
$('text').oninput = grow;
$('text').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('composer').requestSubmit(); } };
$('composer').onsubmit = (e) => {
  e.preventDefault();
  const v = $('text').value.trim();
  if (!v) return;
  if (!ws || ws.readyState !== 1) return toast('서버에 다시 연결된 뒤 보낼 수 있습니다.');
  send({ t: 'msg', ch: curCh, text: v }); $('text').value = ''; grow(); toEnd();
};
$('bFile').onclick = () => $('file').click();
$('file').onchange = () => { sendFiles([...$('file').files]); $('file').value = ''; };
$('text').onpaste = (e) => { if (e.clipboardData.files.length) { e.preventDefault(); sendFiles([...e.clipboardData.files]); } };
document.ondragover = (e) => e.preventDefault();
document.ondrop = (e) => { e.preventDefault(); if (!$('app').hidden && e.dataTransfer.files.length) sendFiles([...e.dataTransfer.files]); };
$('dNews').onclose = () => { P.news = NEWS[0][0]; save(); };
$('oNews').onclick = () => { $('dSet').close(); showNews(); };
window.onfocus = () => { if (!document.fullscreenElement) closePops(); if (!$('app').hidden) { renderMsgs(); renderSide(); } };
window.addEventListener('pagehide', () => { for (const p of [...pcs.values()]) closePc(p, true, true); send({ t: 'bye' }); if (ws) ws.close(); if (pip) pip.win.close(); closeOverlay(); closePops(); });

$('inUrl').value = P.url || (location.protocol.startsWith('http') ? location.origin : '');
for (const n of document.querySelectorAll('.pc')) n.hidden = !desktop;
$('inName').value = P.name; $('inAuto').checked = P.auto;
if (P.url && P.pass && P.name) enter();
