'use strict';
// LiveWall 后端：零依赖，Node 18+
// 作用：浏览器不能直接请求 B 站接口（跨域），所以由这里代理，并做缓存和限流。

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const INDEX_FILE = path.join(__dirname, 'index.html');
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const CACHE_TTL_MS = 20 * 1000; // 同一个 UID 20 秒内不重复请求 B 站
const RATE_LIMIT_PER_MIN = 60; // 每个 IP 每分钟最多 60 次查询
const cache = new Map();
const hits = new Map();

const toHttps = (u) => (u ? String(u).replace(/^http:\/\//, 'https://') : '');

async function biliGet(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Referer: 'https://live.bilibili.com/',
        Accept: 'application/json, text/plain, */*',
      },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function lookup(uid) {
  const cached = cache.get(uid);
  if (cached && Date.now() - cached.t < CACHE_TTL_MS) return cached.v;

  // 直播间信息（状态、标题、封面、人气）+ 主播资料（昵称、头像、粉丝数），并行请求
  const [roomRes, userRes] = await Promise.allSettled([
    biliGet(`https://api.live.bilibili.com/room/v1/Room/getRoomInfoOld?mid=${uid}`),
    biliGet(`https://api.live.bilibili.com/live_user/v1/Master/info?uid=${uid}`),
  ]);

  if (roomRes.status === 'rejected') {
    throw new Error('无法连接 B 站接口：' + roomRes.reason.message);
  }
  const room = roomRes.value;
  if (room.code !== 0) {
    throw new Error(
      room.code === -412
        ? '请求被 B 站风控拦截，请稍后再试'
        : `B 站接口返回错误（${room.code}）${room.message || room.msg || ''}`
    );
  }

  const rd = room.data || {};
  const user =
    userRes.status === 'fulfilled' && userRes.value && userRes.value.code === 0
      ? userRes.value.data || {}
      : {};
  const info = user.info || {};

  const roomId = Number(rd.roomid) || Number(user.room_id) || 0;
  const value = {
    uid: Number(uid),
    name: info.uname || '',
    face: toHttps(info.face),
    follower: typeof user.follower_num === 'number' ? user.follower_num : null,
    hasRoom: roomId > 0,
    roomId,
    title: rd.title || '',
    cover: toHttps(rd.cover),
    liveStatus: Number(rd.liveStatus) || 0, // 0 未开播，1 直播中，2 轮播中
    online: Number(rd.online) || 0,
    url: roomId ? `https://live.bilibili.com/${roomId}` : '',
  };

  if (cache.size > 500) cache.clear();
  cache.set(uid, { t: Date.now(), v: value });
  return value;
}

async function roomToUid(room) {
  const j = await biliGet(`https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${room}`);
  if (j.code !== 0 || !j.data || !j.data.uid) throw new Error('找不到这个直播间');
  return String(j.data.uid);
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

function limited(ip) {
  const now = Date.now();
  const rec = hits.get(ip);
  if (!rec || now - rec.start > 60 * 1000) {
    hits.set(ip, { start: now, n: 1 });
    return false;
  }
  rec.n += 1;
  return rec.n > RATE_LIMIT_PER_MIN;
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, rec] of hits) if (now - rec.start > 60 * 1000) hits.delete(ip);
}, 60 * 1000).unref();

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return send(res, 400, { ok: false, error: '请求无效' });
  }

  if (url.pathname === '/api/room' || url.pathname === '/api/resolve') {
    if (limited(clientIp(req))) {
      return send(res, 429, { ok: false, error: '查询太频繁了，请一分钟后再试' });
    }
  }

  if (url.pathname === '/api/room') {
    let uid = (url.searchParams.get('uid') || '').trim();
    const roomParam = (url.searchParams.get('room') || '').trim();
    try {
      if (!uid && roomParam) {
        if (!/^\d{1,12}$/.test(roomParam)) {
          return send(res, 400, { ok: false, error: '房间号必须是 1–12 位数字' });
        }
        uid = await roomToUid(roomParam);
      }
      if (!/^\d{1,12}$/.test(uid)) {
        return send(res, 400, { ok: false, error: 'UID 必须是 1–12 位数字' });
      }
      return send(res, 200, { ok: true, data: await lookup(uid) });
    } catch (e) {
      return send(res, 502, { ok: false, error: e.message || '查询失败' });
    }
  }

  // 展开 b23.tv 短链（只允许这一个域名，避免被当成通用代理）
  if (url.pathname === '/api/resolve') {
    try {
      const target = new URL(url.searchParams.get('url') || '');
      if (target.protocol !== 'https:' || target.hostname !== 'b23.tv') {
        return send(res, 400, { ok: false, error: '只支持 b23.tv 短链' });
      }
      const r = await fetch(target, { redirect: 'manual', headers: { 'User-Agent': UA } });
      const loc = r.headers.get('location') || '';
      if (!loc) return send(res, 502, { ok: false, error: '短链无法展开' });
      return send(res, 200, { ok: true, url: loc });
    } catch (e) {
      return send(res, 400, { ok: false, error: '短链无效' });
    }
  }

  if (url.pathname === '/healthz') return send(res, 200, 'ok', 'text/plain; charset=utf-8');

  if (url.pathname === '/' || url.pathname === '/index.html') {
    return fs.readFile(INDEX_FILE, (err, buf) => {
      if (err) return send(res, 500, 'index.html 读取失败', 'text/plain; charset=utf-8');
      send(res, 200, buf, 'text/html; charset=utf-8');
    });
  }

  send(res, 404, { ok: false, error: '没有这个页面' });
});

server.listen(PORT, () => console.log(`LiveWall 已启动：http://localhost:${PORT}`));
