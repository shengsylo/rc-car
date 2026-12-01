// LinkHub：LotionHub「桌面小屏 desklink」服务器函数的本地替身（LL001）。
// 照 LotionHub 团队的回复（2026-12-01）：
//   正式地址  https://<项目>.supabase.co/functions/v1/desklink/<路径>（只走 HTTPS 443）
//   这里      http://<Mac>:8095/functions/v1/desklink/<路径>（只在家里局域网 demo / 自动测试）
//
// 设备接口（照 https://lotionhub.com/devkit/desklink.md，LotionHub 已经做好的正式接口）：
//   POST /register · POST /token（回 claimed）· POST /pair（没认领时换新配对码）· GET /me
//   GET /events?since=&wait=25（long-poll；第一次不带 since 只给 cursor；回 events[]、cursor、linked、dnd?）
//   POST /events（一个或 {events:[1–10]} → sent[]）· POST /read（{id} 或 {ids}）· GET /firmware?model=&current=
// 事件字段直接放在每一项上：{cursor, id, type, from, at, data, read_at}
// 服务器 → 设备：对方的 heart/message/status/doodle、read、settings_changed（再 GET /me）、fw_available
// 勿扰时段服务器扣住 heart/message/status/doodle，时段结束再给。错误格式 {error:{code,message}}
//
// /mock/* 是「LotionHub 网站」那部分的替身（认领、连成一对、勿扰、短句、发布固件），只给本机。
// 正式环境这部分用 LotionHub 自己的登录和网页，不是接口。
//
// 规则：device_secret 只存 sha256；令牌 1 小时；每台设备每分钟 30 个事件；注册每 IP 每小时 5 次；
// 配对码 10 分钟、错 5 次锁 10 分钟；短句 ≤ 60 字；涂鸦 ≤ 16KB；互动记录永久保存，设备只拿最近 30 天；
// 「在线」= 最近 60 秒内有 long-poll。
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const BASE = '/functions/v1/desklink';
const USER_TYPES = ['heart', 'message', 'status', 'doodle'];
const STATUSES = ['free', 'busy', 'meeting', 'off'];
const DEFAULT_PRESETS = ['想你', '吃饭没', '加油', '爱你', '早点睡', '在忙，等下找你'];
const TOKEN_TTL = 3600e3, PAIR_TTL = 600e3, DEVICE_WINDOW = 30 * 864e5, ONLINE_MS = 60e3, DL_TTL = 600e3;

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const rid = (p, n = 6) => p + crypto.randomBytes(n).toString('hex');
const isLoop = req => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
const semver = v => String(v || '0').split(/[.-]/).slice(0, 3).map(n => parseInt(n, 10) || 0);
const newer = (a, b) => { const x = semver(a), y = semver(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };

function createHub({ dir, port = 8095, host = '0.0.0.0', log = () => { }, now = () => Date.now(), keyFile, presenceEvery = 10e3 } = {}) {
  const FILE = dir ? path.join(dir, 'linkhub.json') : null;
  const FWDIR = dir ? path.join(dir, 'linkhub-fw') : fs.mkdtempSync(path.join(os.tmpdir(), 'linkhub-fw-'));
  let db = { seq: 0, devices: {}, links: {}, events: [], firmware: [] };
  if (FILE) { try { db = { ...db, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* 第一次 */ } }
  let saveT = null;
  const save = () => {
    if (!FILE || saveT) return;
    saveT = setTimeout(saveNow, 200);
  };
  const saveNow = () => {          // stop() 也叫：不然最后 200ms 的改动没存
    if (!FILE || !saveT) return;
    clearTimeout(saveT); saveT = null;
    const cut = now() - 864e5; db.events = db.events.filter(e => !e.sys || Date.parse(e.at) > cut);   // 系统事件留 1 天，互动永久
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(FILE, JSON.stringify(db), { mode: 0o600 });
  };

  const tokens = new Map();        // token → { dev, exp }
  const polls = new Map();         // dev → { res, timer, since }
  const lastPoll = new Map();      // dev → 时间
  const wasOnline = new Map();
  const watchers = new Set();
  const rate = new Map(), claimFails = new Map(), regRate = new Map(), pairRate = new Map();
  const downloads = new Map();     // 下载令牌 → { file, exp }

  // ---------- 小工具 ----------
  const iso = () => new Date(now()).toISOString();
  const online = id => polls.has(id) || (lastPoll.get(id) || 0) > now() - ONLINE_MS;
  const linkOf = devId => Object.values(db.links).find(l => l.devices.includes(devId)) || null;
  const peerOf = (link, devId) => link && link.devices.find(d => d !== devId);
  const devView = id => { const d = db.devices[id]; return d && { id, name: d.name || null, model: d.model, fw: d.fw, online: online(id), status: d.status || 'free', claimed: !!d.claimed, last_seen: d.lastSeen || null, fw_ok: d.fwOk || null }; };
  const linkView = (l, me) => l && { id: l.id, settings: l.settings, devices: l.devices.map(devView), peer: me ? devView(peerOf(l, me)) : undefined };
  const toWatch = o => { for (const ws of watchers) if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
  const pub = e => ({ id: e.id, type: e.type, from: e.from || null, at: e.at, data: e.data, read_at: e.read_at || null });
  function freshPair(d) {
    if (d.claimed) return null;
    if (!d.pair || d.pair.exp < now()) { d.pair = { code: String(crypto.randomInt(0, 1e6)).padStart(6, '0'), exp: now() + PAIR_TTL }; save(); }
    return d.pair;
  }
  function limited(map, key, max, win) {
    const t = now(), a = (map.get(key) || []).filter(x => t - x < win);
    if (a.length >= max) { map.set(key, a); return true; }
    a.push(t); map.set(key, a); return false;
  }
  // 照 LotionHub desklink.md 的 GET /me
  function dndNow(l) {
    const d = l && l.settings.dnd; if (!d || !d.on) return false;
    const t = new Date(now()), hm = String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0');
    return d.from <= d.to ? hm >= d.from && hm < d.to : hm >= d.from || hm < d.to;
  }
  function me(devId) {
    const d = db.devices[devId]; const l = linkOf(devId); const p = l && db.devices[peerOf(l, devId)];
    return {
      device: { id: devId, name: d.name || null, fw: d.fw, claimed: !!d.claimed, enabled: d.enabled !== false, status: d.status || 'free' },
      link: l ? {
        id: l.id,
        peer: { id: peerOf(l, devId), name: p.name || null, online: online(peerOf(l, devId)), last_seen: p.lastSeen || null, status: p.status || 'free' },
        presets: l.settings.presets, countdown: l.settings.countdown || [],
        dnd: l.settings.dnd.on ? [{ from: l.settings.dnd.from, to: l.settings.dnd.to }] : [],
        buzzer: l.settings.buzzer, dnd_now: dndNow(l),
      } : null,
      server_time: iso(),
    };
  }

  // ---------- 事件 ----------
  // 设备能拿到的：给它的系统事件 + 同一对里对方发的（最近 30 天）
  const HELD = ['heart', 'message', 'status', 'doodle'];   // 勿扰时段服务器扣住这几种，时段结束再给
  const visible = (devId, e) => {
    if (Date.parse(e.at) < now() - DEVICE_WINDOW) return false;
    if (e.to) return e.to === devId;
    const l = linkOf(devId); if (!l || e.link !== l.id || e.from === devId) return false;
    return !(HELD.includes(e.type) && dndNow(l));
  };
  const flat = e => ({ cursor: e.cursor, ...pub(e) });   // 跟正式环境一样：事件字段直接放在每一项上
  // 有勿扰扣住的就不能跳过它们：cursor 只推进到第一条被扣住的前面
  function eventsFor(devId, since) {
    const s = Number(since) || 0, out = [];
    for (const e of db.events) {
      if (Number(e.cursor) <= s) continue;
      if (visible(devId, e)) { out.push(flat(e)); continue; }
      const l = linkOf(devId);
      if (l && e.link === l.id && e.from !== devId && HELD.includes(e.type) && dndNow(l) && Date.parse(e.at) >= now() - DEVICE_WINDOW) break;
    }
    return out.slice(-200);
  }
  const pollReply = (devId, evs, since) => { const l = linkOf(devId); const r = { events: evs, cursor: evs.length ? evs[evs.length - 1].cursor : String(since), linked: !!l }; if (dndNow(l)) r.dnd = true; return r; };
  function push(ev) {
    ev.cursor = String(++db.seq); db.events.push(ev); save();
    for (const [dev, p] of polls) if (visible(dev, ev)) flush(dev);
    toWatch({ op: 'event', cursor: ev.cursor, event: { ...pub(ev), to: ev.to || null } });
    return ev;
  }
  const sys = (to, type, data = {}) => push({ id: rid('sys_', 5), sys: true, to, type, at: iso(), data });
  function flush(dev) {
    const p = polls.get(dev); if (!p) return;
    const evs = eventsFor(dev, p.since); if (!evs.length) return;
    polls.delete(dev); clearTimeout(p.timer); lastPoll.set(dev, now());
    sendJson(p.res, 200, pollReply(dev, evs, p.since));
  }
  function addUserEvent(from, raw, viaWeb) {
    const l = linkOf(from);
    if (!l) return { code: 409, error: 'not_linked' };
    if (!raw || typeof raw !== 'object') return { code: 400, error: 'bad_event' };
    const type = String(raw.type || '');
    if (!USER_TYPES.includes(type)) return { code: 400, error: 'bad_type' };
    const id = String(raw.id || rid('evt_', 5)).slice(0, 40);
    if (!/^[\w.-]{3,40}$/.test(id)) return { code: 400, error: 'bad_id' };
    const dup = db.events.find(e => e.from === from && e.id === id);
    if (dup) return { event: dup, dup: true };                      // 按 id 去重
    if (!viaWeb && limited(rate, from, 30, 60e3)) return { code: 429, error: 'rate_limited' };
    const r = raw.data || {}, data = {};
    if (type === 'message') {
      if (r.preset_id != null) { const i = Number(r.preset_id); if (!(i >= 0 && i < l.settings.presets.length)) return { code: 400, error: 'bad_preset' }; data.preset_id = i; data.text = l.settings.presets[i]; }
      else { const t = String(r.text || '').trim(); if (!t || [...t].length > 60) return { code: 400, error: 'bad_text' }; data.text = t; }
    } else if (type === 'status') {
      if (!STATUSES.includes(r.status)) return { code: 400, error: 'bad_status' };
      data.status = r.status; db.devices[from].status = r.status;
    } else if (type === 'doodle') {
      if (!Array.isArray(r.strokes) || JSON.stringify(r.strokes).length > 16384) return { code: 400, error: 'bad_doodle' };
      data.strokes = r.strokes;
    }
    const ev = push({ id, link: l.id, type, from, at: iso(), data });
    log(`[desklink] ${db.devices[from].name || from} → ${type} ${data.text || data.status || ''}`);
    return { event: ev };
  }
  function markRead(dev, id) {
    const l = linkOf(dev); if (!l) return { code: 409, error: 'not_linked' };
    const target = db.events.find(e => e.id === String(id) && e.link === l.id && e.from && e.from !== dev && !e.sys);
    if (!target) return { code: 404, error: 'no_such_event' };
    if (target.read_at) return { ok: true, dup: true };
    target.read_at = iso();
    push({ id: rid('rd_', 5), link: l.id, type: 'read', from: dev, at: target.read_at, data: { id: target.id } });
    return { ok: true };
  }

  // 上线 / 离线：设备开始 poll = 上线；60 秒没 poll = 离线（每 10 秒检查）
  function presenceCheck(dev) {
    const on = online(dev); if (wasOnline.get(dev) === on) return;
    wasOnline.set(dev, on);
    toWatch({ op: 'presence', device: devView(dev) });   // 正式环境不发 presence 事件：在不在线看 /me
  }
  const pt = setInterval(() => { for (const id of Object.keys(db.devices)) presenceCheck(id); }, presenceEvery); pt.unref && pt.unref();

  // ---------- 认证 ----------
  function devFromReq(req) {
    const h = String(req.headers.authorization || '');
    const t = h.startsWith('Bearer ') && tokens.get(h.slice(7));
    if (!t || t.exp < now() || !db.devices[t.dev]) return null;
    return t.dev;
  }

  // ---------- 签名（替身：模拟 GitHub Actions 用私钥签固件；正式环境私钥只在 GitHub Secrets）----------
  function signingKey() {
    const f = keyFile || (dir && path.join(dir, 'desklink-ota-key.pem'));
    if (f && fs.existsSync(f)) return crypto.createPrivateKey(fs.readFileSync(f));
    return null;
  }

  // ---------- 路由 ----------
  const routes = [];
  const on = (m, p, fn, opt = {}) => routes.push({ m, re: p instanceof RegExp ? p : new RegExp('^' + p.replace(/:(\w+)/g, '(?<$1>[\\w.-]+)') + '$'), fn, ...opt });

  on('POST', BASE + '/register', (req, b) => {
    if (!isLoop(req) && limited(regRate, req.socket.remoteAddress, 5, 3600e3)) return [429, { error: 'rate_limited' }];
    const hw = String(b.hw_id || '').slice(0, 32), model = String(b.model || '').slice(0, 24), fw = String(b.fw || '').slice(0, 16);
    if (!hw || !model) return [400, { error: 'hw_id and model required' }];
    const id = rid('dev_', 4), secret = crypto.randomBytes(24).toString('base64url');
    db.devices[id] = { hw, model, fw, secretHash: sha(secret), created: iso(), claimed: false, name: null, status: 'free' };
    const pair = freshPair(db.devices[id]); save();
    toWatch({ op: 'state' });
    log(`[desklink] 新设备 ${id}（${model}）配对码 ${pair.code}`);
    return [201, { device_id: id, device_secret: secret, pair_code: pair.code, pair_expires_in: PAIR_TTL / 1000 }];
  });
  on('POST', BASE + '/token', (req, b) => {
    const d = db.devices[b.device_id];
    if (!d || d.secretHash !== sha(String(b.device_secret || ''))) return [401, { error: 'bad_credentials' }];
    if (b.fw) {   // 每次换令牌都报版本：网页看得到更新成功没有
      const fw = String(b.fw).slice(0, 16);
      if (d.pendingFw && fw === d.pendingFw) { d.fwOk = { version: fw, at: iso() }; d.pendingFw = null; }
      d.fw = fw;
    }
    const tok = crypto.randomBytes(24).toString('base64url');
    tokens.set(tok, { dev: b.device_id, exp: now() + TOKEN_TTL }); save(); toWatch({ op: 'state' });
    return [200, { access_token: tok, expires_in: TOKEN_TTL / 1000, claimed: !!d.claimed }];
  });
  // 还没认领：每 10 分钟拿一个新配对码；认领后 409
  on('POST', BASE + '/pair', (req, b, dev) => {
    const d = db.devices[dev];
    if (d.claimed) return [409, { error: 'already_claimed' }];
    if (limited(pairRate, dev, 12, 3600e3)) return [429, { error: 'rate_limited' }];
    d.pair = null; const p = freshPair(d);
    return [200, { pair_code: p.code, pair_expires_in: PAIR_TTL / 1000 }];
  }, { dev: true });
  on('GET', BASE + '/me', (req, b, dev) => [200, me(dev)], { dev: true });
  on('GET', BASE + '/events', (req, b, dev, m, u, res) => {
    lastPoll.set(dev, now());
    if (!u.searchParams.has('since')) return [200, pollReply(dev, [], String(db.seq))];   // 第一次不带 since：只给 cursor，不回放历史
    const since = u.searchParams.get('since');
    const wait = Math.min(25, Math.max(0, Number(u.searchParams.get('wait') || 0)));
    const evs = eventsFor(dev, since);
    if (evs.length || !wait) return [200, pollReply(dev, evs, since)];
    const old = polls.get(dev); if (old) { clearTimeout(old.timer); sendJson(old.res, 200, pollReply(dev, [], old.since)); }   // 同一台只留最新一个
    const timer = setTimeout(() => { if (polls.get(dev) && polls.get(dev).res === res) { polls.delete(dev); lastPoll.set(dev, now()); sendJson(res, 200, pollReply(dev, [], since)); } }, wait * 1000);
    polls.set(dev, { res, timer, since });
    res.on('close', () => { const p = polls.get(dev); if (p && p.res === res) { clearTimeout(p.timer); polls.delete(dev); lastPoll.set(dev, now()); } });
    presenceCheck(dev);
    return null;   // 晚点回
  }, { dev: true });
  // 一个事件，或 {events:[1–10 个]}；回 sent[{id, cursor, dup}]
  on('POST', BASE + '/events', (req, b, dev) => {
    if (db.devices[dev].enabled === false) return [403, { error: 'disabled' }];
    const list = Array.isArray(b.events) ? b.events : [b.event || b];
    if (!list.length || list.length > 10) return [400, { error: 'bad_batch' }];
    const sent = [];
    for (const e of list) {
      const r = addUserEvent(dev, e, false);
      if (r.error) return [r.code, { error: r.error }];
      sent.push({ id: r.event.id, cursor: r.event.cursor, dup: !!r.dup });
    }
    return [200, { sent }];
  }, { dev: true });
  on('POST', BASE + '/read', (req, b, dev) => {
    const ids = Array.isArray(b.ids) ? b.ids : [b.id];
    let n = 0;
    for (const id of ids) { const r = markRead(dev, id); if (r.error && ids.length === 1) return [r.code, { error: r.error }]; if (r.ok && !r.dup) n++; }
    return [200, { read: n }];
  }, { dev: true });
  on('GET', BASE + '/firmware', (req, b, dev, m, u) => {
    const model = u.searchParams.get('model') || db.devices[dev].model, cur = u.searchParams.get('current') || db.devices[dev].fw;
    const fw = db.firmware.filter(f => f.model === model && (f.targets === 'all' || f.targets.includes(dev)) && newer(f.version, cur))
      .sort((a, c) => newer(a.version, c.version) ? -1 : 1)[0];
    if (!fw) return [204, null];
    const t = crypto.randomBytes(16).toString('hex'); downloads.set(t, { file: fw.file, exp: now() + DL_TTL });
    db.devices[dev].pendingFw = fw.version; save();
    const host = req.headers.host || `127.0.0.1:${port}`;
    return [200, { version: fw.version, url: `http://${host}/mock-dl/${t}.bin`, sha256: fw.sha256, size: fw.size, sig: fw.sig }];
  }, { dev: true });

  // --- /mock/*：LotionHub 网站那部分的替身（只给本机）---
  on('GET', '/mock/state', () => [200, state()], { web: true });
  on('POST', '/mock/claim', (req, b) => {
    const ip = req.socket.remoteAddress, f = claimFails.get(ip) || { n: 0, until: 0 };
    if (f.until > now()) return [429, { error: 'locked', retry_in: Math.ceil((f.until - now()) / 1000) }];
    const code = String(b.pair_code || '').replace(/\D/g, '');
    const id = Object.keys(db.devices).find(k => { const d = db.devices[k]; return !d.claimed && d.pair && d.pair.code === code && d.pair.exp > now(); });
    if (!id) { f.n++; if (f.n >= 5) { f.until = now() + 600e3; f.n = 0; } claimFails.set(ip, f); return [404, { error: 'bad_code' }]; }
    claimFails.delete(ip);
    const d = db.devices[id]; d.claimed = true; d.name = String(b.name || '').trim().slice(0, 16) || id; d.pair = null; save();
    return [200, { device: devView(id) }];
  }, { web: true });
  on('DELETE', '/mock/devices/:id', (req, b, dev, m) => {
    const id = m.groups.id; if (!db.devices[id]) return [404, { error: 'not_found' }];
    const l = linkOf(id); if (l) { delete db.links[l.id]; }
    for (const [k, t] of tokens) if (t.dev === id) tokens.delete(k);   // 解绑 = 马上作废
    const p = polls.get(id); if (p) { clearTimeout(p.timer); polls.delete(id); sendJson(p.res, 401, { error: 'revoked' }); }
    delete db.devices[id]; save(); toWatch({ op: 'state' });
    return [200, { ok: true }];
  }, { web: true });
  on('POST', '/mock/links', (req, b) => {
    const ds = (b.devices || []).map(String);
    if (ds.length !== 2 || ds[0] === ds[1]) return [400, { error: 'need two devices' }];
    for (const d of ds) { if (!db.devices[d] || !db.devices[d].claimed) return [400, { error: `${d} not claimed` }]; if (linkOf(d)) return [409, { error: `${d} already linked` }]; }
    const id = rid('lnk_', 4);
    db.links[id] = { id, devices: ds, created: iso(), settings: { presets: [...DEFAULT_PRESETS], dnd: { on: false, from: '22:00', to: '08:00' }, buzzer: true, countdown: null } };
    save();
    return [201, { link: linkView(db.links[id]) }];
  }, { web: true });
  on('PATCH', '/mock/links/:id', (req, b, dev, m) => {
    const l = db.links[m.groups.id]; if (!l) return [404, { error: 'not_found' }];
    const s = b.settings || b;
    if (Array.isArray(s.presets)) {
      const p = s.presets.map(x => String(x).trim()).filter(Boolean);
      if (p.length < 1 || p.length > 8 || p.some(x => [...x].length > 12)) return [400, { error: 'presets: 1–8 个，每个 ≤ 12 字' }];
      l.settings.presets = p;
    }
    if (s.dnd) {
      const ok = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
      const d = { ...l.settings.dnd, ...s.dnd };
      if (!ok(d.from) || !ok(d.to)) return [400, { error: 'dnd 时间格式 HH:MM' }];
      l.settings.dnd = { on: !!d.on, from: d.from, to: d.to };
    }
    if (s.buzzer != null) l.settings.buzzer = !!s.buzzer;
    save();
    for (const d of l.devices) sys(d, 'settings_changed', {});   // 正式环境：收到后再 GET /me
    return [200, { link: linkView(l) }];
  }, { web: true });
  on('POST', '/mock/links/:id/events', (req, b, dev, m) => {
    const l = db.links[m.groups.id]; if (!l) return [404, { error: 'not_found' }];
    const as = String(b.as || ''); if (!l.devices.includes(as)) return [400, { error: 'as: 要代表 link 里的哪台设备发' }];
    const r = addUserEvent(as, b.event || b, true);
    return r.error ? [r.code, { error: r.error }] : [200, { ok: true, cursor: r.event.cursor }];
  }, { web: true });
  on('GET', '/mock/links/:id/events', (req, b, dev, m) => [200, { events: db.events.filter(e => e.link === m.groups.id && !e.sys).map(e => ({ cursor: e.cursor, event: pub(e) })) }], { web: true });
  // 发布固件（替身：模拟 GitHub Actions「编译 → sha256 → 签名 → 上传」）。targets：'all' 或设备 id 列表（先发给指定设备）
  on('POST', '/mock/firmware', (req, b) => {
    let bin;
    if (b.file) { const p = path.resolve(String(b.file)); if (!p.endsWith('.bin')) return [400, { error: '只收 .bin' }]; try { bin = fs.readFileSync(p); } catch { return [400, { error: '读不到这个文件' }]; } }
    else if (b.base64) bin = Buffer.from(String(b.base64), 'base64');
    else return [400, { error: 'file 或 base64' }];
    const r = publish({ model: b.model, version: b.version, bin, targets: b.targets });
    return r.error ? [r.code, { error: r.error }] : [201, r.fw];
  }, { web: true });
  // 发布固件（替身：模拟 GitHub Actions「编译 → sha256 → 签名 → 上传」）。targets：'all' 或设备 id 列表（先发给指定设备）
  function publish({ model, version, bin, targets }) {
    const key = signingKey(); if (!key) return { code: 400, error: '没有签名私钥（~/.rcstudio/desklink-ota-key.pem）' };
    model = String(model || ''); version = String(version || '');
    if (!/^[\w-]{2,24}$/.test(model) || !/^\d+\.\d+\.\d+$/.test(version)) return { code: 400, error: 'model / version 不对' };
    if (!bin || !bin.length || bin.length > 8 * 1024 * 1024) return { code: 400, error: '固件是空的或超过 8MB' };
    if (bin[0] !== 0xE9) return { code: 400, error: '不是 ESP32 的 app.bin' };
    if (db.firmware.some(f => f.model === model && f.version === version)) return { code: 409, error: `${model} ${version} 已经发过了：改版本号再发` };
    fs.mkdirSync(FWDIR, { recursive: true });
    const file = path.join(FWDIR, `${model}-${version}.bin`); fs.writeFileSync(file, bin);
    const sig = crypto.sign('sha256', bin, key).toString('base64');   // ECDSA P-256，DER，签整个 bin
    const tg = targets === 'all' || !targets || (Array.isArray(targets) && !targets.length) ? 'all' : [].concat(targets).map(String);
    const fw = { model, version, sha256: sha(bin), size: bin.length, sig, file, targets: tg, created: iso() };
    db.firmware.push(fw); save();
    for (const [id, d] of Object.entries(db.devices)) if (d.model === model && (tg === 'all' || tg.includes(id)) && newer(version, d.fw)) sys(id, 'fw_available', { model, version });
    log(`[desklink] 发布固件 ${model} ${version}（${Math.round(bin.length / 1024)}KB）→ ${tg === 'all' ? '全部' : tg.join(',')}`);
    toWatch({ op: 'state' });
    return { fw: { ...fw, file: undefined } };
  }

  function state() {
    const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
    return {
      devices: Object.keys(db.devices).map(id => ({ ...devView(id), pair_code: (db.devices[id].pair && db.devices[id].pair.exp > now()) ? db.devices[id].pair.code : null })),
      links: Object.values(db.links).map(l => linkView(l)),
      events: db.events.filter(e => !e.sys).slice(-50).map(e => ({ cursor: e.cursor, event: pub(e) })),
      firmware: db.firmware.map(f => ({ model: f.model, version: f.version, size: f.size, sha256: f.sha256.slice(0, 12), targets: f.targets, created: f.created })),
      signing: !!signingKey(), base: BASE,
      sim_urls: ips.map(ip => `http://${ip}:${port}/sim`), hub_urls: ips.map(ip => `http://${ip}:${port}${BASE}`),
    };
  }

  const STATIC = { '/': 'console.html', '/sim': 'sim.html' };
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (req.method === 'GET' && STATIC[u.pathname]) {
      if (u.pathname === '/' && !isLoop(req)) { res.writeHead(403); return res.end('控制台只给本机'); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return fs.createReadStream(path.join(__dirname, STATIC[u.pathname])).pipe(res);
    }
    const dl = u.pathname.match(/^\/mock-dl\/([0-9a-f]{32})\.bin$/);
    if (dl) {   // 正式环境是储存桶的 10 分钟下载连结
      const d = downloads.get(dl[1]);
      if (!d || d.exp < now()) { res.writeHead(404); return res.end(); }
      const st = fs.statSync(d.file);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': st.size });
      return fs.createReadStream(d.file).pipe(res);
    }
    const r = routes.find(x => x.m === req.method && x.re.test(u.pathname));
    if (!r) return sendJson(res, 404, { error: 'not_found' });
    if (r.web) {
      const o = req.headers.origin;
      if (!isLoop(req) || (o && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(o))) return sendJson(res, 403, { error: 'local only' });
    }
    let dev = null;
    if (r.dev) { dev = devFromReq(req); if (!dev) return sendJson(res, 401, { error: 'bad_token' }); db.devices[dev].lastSeen = iso(); }
    let b = {};
    if (['POST', 'PATCH'].includes(req.method)) {
      try { b = JSON.parse(await body(req) || '{}'); } catch { return sendJson(res, 400, { error: 'bad_json' }); }
    }
    try { const out = r.fn(req, b, dev, u.pathname.match(r.re), u, res); if (out) sendJson(res, out[0], out[1]); }
    catch (e) { log('[desklink] ✗ ' + e.stack); sendJson(res, 500, { error: 'server_error' }); }
  });
  server.keepAliveTimeout = 30e3;

  // 控制台实时刷新（只给本机）
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, sock, head) => {
    if (req.url !== '/mock/watch' || !isLoop(req)) return sock.destroy();
    wss.handleUpgrade(req, sock, head, ws => { watchers.add(ws); ws.on('close', () => watchers.delete(ws)); });
  });

  const st = { running: false, since: null, error: null };
  function status() { return { ...st, port, base: BASE, devices: Object.keys(db.devices).map(devView), links: Object.keys(db.links).length, firmware: db.firmware.length }; }
  return {
    start: () => new Promise((resolve, reject) => {
      if (st.running) return resolve(status());
      const onErr = e => { st.error = e.code === 'EADDRINUSE' ? `端口 ${port} 被占用` : e.message; reject(new Error(st.error)); };
      server.once('error', onErr);
      server.listen(port, host, () => { server.off('error', onErr); st.running = true; st.since = now(); st.error = null; resolve(status()); });
    }),
    stop: () => new Promise(resolve => {
      if (!st.running) return resolve(status());
      saveNow();
      for (const [, p] of polls) { clearTimeout(p.timer); try { p.res.end(); } catch { } } polls.clear();
      for (const ws of watchers) ws.terminate();
      server.close(() => { st.running = false; st.since = null; resolve(status()); });
      if (server.closeAllConnections) server.closeAllConnections();
    }),
    status, publish, state, server, _db: () => db,
  };
}

function sendJson(res, code, obj) {
  if (res.headersSent || res.writableEnded) return;
  if (obj && typeof obj.error === 'string') obj = { ...obj, error: { code: obj.error, message: obj.error } };   // 正式环境的错误格式
  const h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (code === 429) h['Retry-After'] = '10';
  res.writeHead(code, h);
  res.end(obj == null ? '' : JSON.stringify(obj));
}
function body(req) { return new Promise((res, rej) => { let s = ''; req.on('data', d => { s += d; if (s.length > 12e6) { rej(new Error('too big')); req.destroy(); } }); req.on('end', () => res(s)); }); }

// 签名用的密钥：第一次自动生成 ECDSA P-256，私钥只在这台 Mac（以后放进 GitHub Secrets），公钥编进固件
function ensureSigningKey(dir) {
  const f = path.join(dir, 'desklink-ota-key.pem');
  if (!fs.existsSync(f)) {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(f, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  }
  const pub = crypto.createPublicKey(crypto.createPrivateKey(fs.readFileSync(f))).export({ type: 'spki', format: 'pem' });
  return { file: f, publicPem: pub };
}

module.exports = { createHub, ensureSigningKey, DEFAULT_PRESETS, BASE };

// 单独跑：node linkhub/hub.js  （平时由 RC Studio 开关）
if (require.main === module) {
  const d = process.env.RCSTUDIO_HOME || path.join(os.homedir(), '.rcstudio');
  ensureSigningKey(d);
  const h = createHub({ dir: d, port: Number(process.env.LINKHUB_PORT || 8095), log: console.log });
  h.start().then(s => console.log(`LinkHub ▶ http://127.0.0.1:${s.port}/  （手机当对方：http://<Mac IP>:${s.port}/sim）`));
}
