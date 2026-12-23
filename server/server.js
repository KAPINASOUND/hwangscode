'use strict';
// 황스코드 접속 서버: 사람 연결, 채팅 기록, 파일 보관. 음성과 화면 영상은 PC끼리 직접 오갑니다.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const FILES = path.join(DATA, 'files');
const LOG = path.join(DATA, 'events.jsonl');
const MAX_FILE = 25 * 1024 * 1024;
const MAX_DISK = 700 * 1024 * 1024;
const MAX_EVENTS = 5000;
const MAX_USERS = 20;
const GRACE_MS = 12000;
fs.mkdirSync(FILES, { recursive: true });

let INVITE = (process.env.INVITE_CODE || '').trim();
if (!INVITE) {
  INVITE = String(crypto.randomInt(10000)).padStart(4, '0');
  console.log(`INVITE_CODE 가 없어 임시 비밀번호를 만들었습니다: ${INVITE}`);
}
if (!/^\d{4}$/.test(INVITE)) { console.error('INVITE_CODE 는 숫자 4자리여야 합니다.'); process.exit(1); }
function persistentSecret() {
  const f = path.join(DATA, 'secret');
  try { return fs.readFileSync(f, 'utf8'); } catch {}
  const s = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(f, s, { mode: 0o600 });
  return s;
}
const SECRET = process.env.SERVER_SECRET || persistentSecret();

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const eq = (a, b) => crypto.timingSafeEqual(Buffer.from(sha(String(a))), Buffer.from(sha(String(b))));
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
// 비밀번호를 한 번 맞힌 PC에 주는 통행증. 비밀번호를 바꾸면 모두 무효가 된다
const passFor = (uid) => crypto.createHmac('sha256', SECRET).update(`pass|${uid}|${INVITE}`).digest('hex');
const FILE_ID = /^[a-f0-9]{64}$/;

/* ---------- 기록: 서명된 이벤트. 무료 서버가 초기화돼도 친구들 PC의 사본으로 복구된다 ---------- */
const events = new Map();
const deleted = new Set();
const channels = new Map();
const sign = (e) => crypto.createHmac('sha256', SECRET)
  .update(JSON.stringify([e.id, e.ts, e.type, e.uid, e.name, e.data])).digest('hex');

function rebuildChannels() {
  channels.clear();
  channels.set('t-main', { id: 't-main', kind: 'text', name: '일반' });
  channels.set('v-main', { id: 'v-main', kind: 'voice', name: '음성방' });
  const list = [...events.values()].filter((e) => e.type === 'chan' || e.type === 'chandel').sort((a, b) => a.ts - b.ts);
  const gone = new Set(list.filter((e) => e.type === 'chandel').map((e) => e.data.cid));
  for (const e of list) if (e.type === 'chan') channels.set(e.data.cid, { id: e.data.cid, kind: e.data.kind, name: e.data.name });
  for (const id of gone) channels.delete(id);
}
function apply(e) {
  if (events.has(e.id) || deleted.has(e.id)) return false;
  events.set(e.id, e);
  if (e.type === 'del') { deleted.add(e.data.target); events.delete(e.data.target); }
  if (e.type === 'chan' || e.type === 'chandel') rebuildChannels();
  return true;
}
function trim() {
  if (events.size <= MAX_EVENTS + 200) return;
  const msgs = [...events.values()].filter((e) => e.type === 'msg').sort((a, b) => a.ts - b.ts);
  for (const e of msgs.slice(0, events.size - MAX_EVENTS)) events.delete(e.id);
  compact();
}
function compact() {
  const tmp = LOG + '.tmp';
  fs.writeFileSync(tmp, [...events.values()].map((e) => JSON.stringify(e) + '\n').join(''));
  fs.renameSync(tmp, LOG);
}
const append = (list) => fs.appendFileSync(LOG, list.map((e) => JSON.stringify(e) + '\n').join(''));

rebuildChannels();
if (fs.existsSync(LOG)) {
  for (const line of fs.readFileSync(LOG, 'utf8').split('\n')) {
    if (!line) continue;
    try { apply(JSON.parse(line)); } catch {}
  }
  compact();
}
function record(user, type, data) {
  const e = { id: crypto.randomUUID(), ts: Date.now(), type, uid: user.uid, name: user.name, data };
  e.sig = sign(e);
  apply(e);
  if (type === 'del') compact(); else append([e]);
  trim();
  broadcast({ t: 'events', list: [e] });
}

/* ---------- 새 버전 공지: GitHub 에 새 설치 파일이 올라오면 채팅방에 한 번 알린다 ---------- */
const FEED = process.env.UPDATE_FEED || 'https://github.com/KAPINASOUND/hwangscode/releases/latest/download/latest.yml';
const FEED_MS = Number(process.env.UPDATE_EVERY_MS) || 120e3;
const NOTICE_AFTER = [1, 1, 10]; // 공지 기능이 생기기 전 버전은 알리지 않는다
async function checkVersion() {
  try {
    const r = await fetch(FEED, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const y = (await r.text()).slice(0, 5000), v = /^version: *['"]?(\d+)\.(\d+)\.(\d+)['"]?\s*$/m.exec(y), ts = Date.parse(/^releaseDate: *['"]?([^'"\s]+)/m.exec(y)?.[1]);
    if (!v || !ts) return;
    const n = v.slice(1).map(Number), d = n.map((x, i) => x - NOTICE_AFTER[i]).find((x) => x);
    if (!(d > 0)) return;
    // 번호와 시각이 버전마다 늘 같아서, 서버가 초기화되거나 친구 PC의 사본으로 복구돼도 두 번 뜨지 않는다
    const id = `notice-${n.join('.')}`;
    if (events.has(id)) return;
    const at = new Date(ts).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const e = { id, ts, type: 'msg', uid: 'notice', name: '공지', data: { ch: 't-main', text: `새 버전을 출시했습니다\n${at} · v${n.join('.')}\n업데이트해 주세요. 설정 → 앱에서 업데이트를 확인할 수 있습니다.`, file: null, notice: true } };
    e.sig = sign(e);
    if (apply(e)) { append([e]); trim(); broadcast({ t: 'events', list: [e] }); }
  } catch (e) { console.warn('새 버전 확인 실패:', e.message); }
}

/* ---------- 접속자 ---------- */
const users = new Map(); // sid -> user
const tokens = new Map(); // 파일 요청용 토큰 -> sid
const send = (ws, m) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };
const broadcast = (m) => { const s = JSON.stringify(m); for (const u of users.values()) if (u.ws && u.ws.readyState === 1) u.ws.send(s); };
const publicUsers = () => [...users.values()].map(({ sid, uid, name, vc, mute, deaf, share }) => ({ sid, uid, name, vc, mute, deaf, share }));
const pushUsers = () => broadcast({ t: 'users', list: publicUsers() });

function dropUser(u) {
  clearTimeout(u.timer);
  if (users.get(u.sid) !== u) return;
  users.delete(u.sid);
  tokens.delete(u.token);
  pushUsers();
}

let iceCache = { at: 0, list: null };
async function iceServers() {
  const base = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
  const { TURN_KEY_ID: id, TURN_KEY_API_TOKEN: key } = process.env;
  if (!id || !key) return base;
  if (iceCache.list && Date.now() - iceCache.at < 3600e3) return iceCache.list;
  try {
    const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${id}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: 86400 }),
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    iceCache = { at: Date.now(), list: (await r.json()).iceServers };
    return iceCache.list;
  } catch (e) {
    console.error('TURN 정보를 받지 못했습니다:', e.message);
    return base;
  }
}

/* ---------- HTTP ---------- */
const PUB = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.woff': 'font/woff' };
const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, OPTIONS');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const end = (c, body = '') => { res.statusCode = c; res.end(body); };
  if (req.method === 'OPTIONS') return end(204);
  const p = req.url.split('?')[0];
  if (p === '/health') return end(200, 'ok');
  const m = p.match(/^\/files\/([a-f0-9]{64})$/);
  if (m) {
    if (!tokens.has((req.headers.authorization || '').replace('Bearer ', ''))) return end(401);
    const file = path.join(FILES, m[1]);
    if (req.method === 'GET') {
      const s = fs.createReadStream(file);
      s.on('open', () => { res.setHeader('Content-Type', 'application/octet-stream'); s.pipe(res); });
      s.on('error', () => (res.headersSent ? res.destroy() : end(404)));
      return;
    }
    if (req.method === 'PUT') return upload(req, end, file, m[1]);
    return end(405);
  }
  if (req.method !== 'GET') return end(405);
  const f = path.join(PUB, p === '/' ? 'index.html' : path.basename(p));
  fs.readFile(f, (err, buf) => {
    if (err) return end(404, 'not found');
    res.setHeader('Content-Type', TYPES[path.extname(f)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-cache');
    end(200, buf);
  });
});

function upload(req, end, file, id) {
  if (Number(req.headers['content-length']) > MAX_FILE) { end(413); return req.destroy(); }
  if (fs.existsSync(file)) { req.resume(); return end(200); }
  const tmp = path.join(DATA, 'up-' + crypto.randomUUID());
  const out = fs.createWriteStream(tmp);
  const hash = crypto.createHash('sha256');
  let size = 0, bad = false;
  const fail = (c) => { if (bad) return; bad = true; out.destroy(); fs.rm(tmp, { force: true }, () => {}); if (c) end(c); };
  req.on('data', (d) => {
    if (bad) return;
    size += d.length;
    if (size > MAX_FILE) { fail(413); return req.destroy(); }
    hash.update(d);
  });
  req.on('aborted', () => fail(0));
  out.on('error', () => fail(500));
  req.pipe(out);
  out.on('finish', () => {
    if (bad) return;
    if (hash.digest('hex') !== id) return fail(400);
    fs.renameSync(tmp, file);
    evict();
    end(201);
  });
}
function evict() {
  const list = fs.readdirSync(FILES).map((n) => { const s = fs.statSync(path.join(FILES, n)); return { n, size: s.size, at: s.mtimeMs }; }).sort((a, b) => a.at - b.at);
  let total = list.reduce((a, f) => a + f.size, 0);
  while (total > MAX_DISK && list.length > 1) { const f = list.shift(); fs.rmSync(path.join(FILES, f.n), { force: true }); total -= f.size; }
}

/* ---------- WebSocket ---------- */
const wss = new WebSocketServer({ server, maxPayload: 1024 * 1024 });
// 4자리는 1만 가지뿐이라 시도 횟수를 막는다. 한 곳에서 5번, 전체에서 한 시간에 10번.
// 이미 들어온 적 있는 PC는 통행증을 쓰므로 잠겨도 영향이 없다.
const fails = new Map();
let failTotal = 0;
setInterval(() => { fails.clear(); failTotal = 0; }, 60 * 60e3).unref();

wss.on('connection', (ws, req) => {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim();
  let user = null, budget = 200;
  const refill = setInterval(() => { budget = Math.min(200, budget + 40); }, 1000);
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  const joinTimer = setTimeout(() => { if (!user) ws.close(); }, 10000);

  ws.on('message', async (raw) => {
    if (--budget < 0) return;
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;

    if (!user) {
      if (m.t !== 'join') return;
      const sid = str(m.sid, 40), name = str(m.name, 20).trim(), secret = str(m.secret, 100);
      const known = secret.length >= 32 && m.pass && eq(str(m.pass, 100), passFor(sha('uid:' + secret).slice(0, 24)));
      if (!known) {
        if (m.pass && !m.code) { send(ws, { t: 'denied', why: '비밀번호가 바뀌었습니다. 새 비밀번호를 넣어 주세요.' }); return ws.close(); }
        if (failTotal >= 10 || (fails.get(ip) || 0) >= 5) { send(ws, { t: 'denied', why: '비밀번호를 여러 번 틀려 잠겼습니다. 한 시간 안에 풀립니다.' }); return ws.close(); }
        if (!eq(str(m.code, 100), INVITE)) {
          failTotal++; fails.set(ip, (fails.get(ip) || 0) + 1);
          send(ws, { t: 'denied', why: '비밀번호가 맞지 않습니다.' });
          return ws.close();
        }
      }
      if (!name || sid.length < 16 || str(m.secret, 100).length < 32) { send(ws, { t: 'denied', why: '닉네임을 확인해 주세요.' }); return ws.close(); }
      const uid = sha('uid:' + m.secret).slice(0, 24);
      const old = users.get(sid);
      if (old && old.uid !== uid) return ws.close();
      for (const g of [...users.values()]) if (g.uid === uid && g.sid !== sid && !g.ws) dropUser(g); // 앱을 다시 켠 경우 예전 자리 정리
      if (!old && users.size >= MAX_USERS) { send(ws, { t: 'denied', why: '서버 인원이 가득 찼습니다.' }); return ws.close(); }
      clearTimeout(joinTimer);
      if (old) {
        clearTimeout(old.timer);
        user = old;
        const prev = old.ws;
        user.ws = ws; user.name = name;
        if (prev && prev !== ws) prev.terminate();
      } else {
        user = { sid, uid, name, ws, vc: null, mute: false, deaf: false, share: null, token: crypto.randomBytes(24).toString('hex') };
        users.set(sid, user);
        tokens.set(user.token, sid);
      }
      const u = user;
      const ice = await iceServers();
      send(ws, { t: 'welcome', uid: u.uid, pass: passFor(u.uid), token: u.token, ice, events: [...events.values()], full: events.size >= MAX_EVENTS, maxFile: MAX_FILE });
      return pushUsers();
    }

    switch (m.t) {
      case 'bye': return dropUser(user);
      case 'ping': return send(ws, { t: 'pong' });
      case 'name': {
        const n = str(m.name, 20).trim();
        if (n) { user.name = n; pushUsers(); }
        return;
      }
      case 'seed': { // 서버가 비었을 때 친구 PC의 사본으로 복구. 이 서버가 서명한 것만 받는다.
        const added = (Array.isArray(m.list) ? m.list : []).slice(0, 500).filter((e) =>
          e && typeof e.sig === 'string' && e.data && !events.has(e.id) && !deleted.has(e.id) && eq(e.sig, sign(e)) && events.size < MAX_EVENTS && apply(e));
        if (added.length) { compact(); broadcast({ t: 'events', list: added, old: true }); }
        const need = [...new Set(added.map((e) => e.data.file && e.data.file.id).filter((id) => id && !fs.existsSync(path.join(FILES, id))))];
        if (need.length) send(ws, { t: 'need', files: need });
        return;
      }
      case 'msg': {
        const text = str(m.text, 4000).trim(), ch = channels.get(m.ch);
        if (!ch || ch.kind !== 'text') return;
        let file = null;
        if (m.file && FILE_ID.test(m.file.id) && fs.existsSync(path.join(FILES, m.file.id)))
          file = { id: m.file.id, name: str(m.file.name, 200) || '파일', size: Number(m.file.size) || 0, mime: str(m.file.mime, 100) };
        if (text || file) record(user, 'msg', { ch: ch.id, text, file });
        return;
      }
      case 'pic': { // 프로필 사진. 기록으로 남겨서 접속하지 않은 사람의 사진도 채팅에 보인다
        let file = null;
        if (m.id) {
          if (!FILE_ID.test(m.id)) return;
          try { if (fs.statSync(path.join(FILES, m.id)).size > 300 * 1024) return; } catch { return; }
          file = { id: m.id, name: '프로필', size: 0, mime: 'image/jpeg' };
        }
        for (const e of [...events.values()]) if (e.type === 'pic' && e.uid === user.uid) events.delete(e.id); // 예전 사진 기록은 지운다
        return record(user, 'pic', { file });
      }
      case 'del': {
        const e = events.get(m.id);
        if (e && e.type === 'msg' && e.uid === user.uid) record(user, 'del', { target: e.id });
        return;
      }
      case 'chan': {
        const name = str(m.name, 30).trim();
        if (!name) return;
        const cur = channels.get(m.cid);
        if (!cur && channels.size >= 50) return;
        return record(user, 'chan', cur ? { cid: cur.id, kind: cur.kind, name } : { cid: crypto.randomUUID(), kind: m.kind === 'voice' ? 'voice' : 'text', name });
      }
      case 'chandel': {
        const c = channels.get(m.cid);
        if (!c || [...channels.values()].filter((x) => x.kind === c.kind).length < 2) return;
        record(user, 'chandel', { cid: c.id });
        for (const u of users.values()) if (u.vc === c.id) { u.vc = null; u.share = null; }
        return pushUsers();
      }
      case 'voice': {
        const c = channels.get(m.ch);
        user.vc = c && c.kind === 'voice' ? c.id : null;
        user.mute = !!m.mute; user.deaf = !!m.deaf;
        const want = user.vc && m.share ? str(m.share, 40) : null;
        // 화면 공유는 한 음성방에 두 명까지. 둘이 동시에 눌러도 먼저 온 쪽만 받는다
        const fullUp = want && [...users.values()].filter((u) => u !== user && u.vc === user.vc && u.share).length >= 2;
        user.share = fullUp ? null : want;
        if (fullUp) send(user.ws, { t: 'sharefull' });
        return pushUsers();
      }
      case 'sig': {
        const to = users.get(m.to);
        if (to && user.vc && to.vc === user.vc) send(to.ws, { t: 'sig', from: user.sid, data: m.data });
      }
    }
  });

  ws.on('close', () => {
    clearInterval(refill); clearTimeout(joinTimer);
    // 잠깐 끊긴 경우 통화를 유지하도록 조금 기다린다
    if (user && user.ws === ws) { const u = user; u.ws = null; u.timer = setTimeout(() => dropUser(u), u.vc ? GRACE_MS : 0); }
  });
});
setInterval(() => {
  for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); }
}, 20000).unref();

server.listen(PORT, () => console.log(`황스코드 서버 실행 중: http://localhost:${PORT}`));
checkVersion(); setInterval(checkVersion, FEED_MS).unref();
