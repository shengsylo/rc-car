// LinkHub 自动测试：node linkhub/test.js
// 照 LotionHub 的 desklink.md（正式接口）：注册 → /token claimed → /pair → 认领 → 连成一对 → 第一次 poll 只给 cursor
// → long-poll 收事件（平的字段）→ /read → 去重 → 补收 → 勿扰扣住再放 → settings_changed → 限流 → 错误格式 → OTA → 解绑
'use strict';
const assert = require('assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createHub, ensureSigningKey, BASE } = require('./hub');

const PORT = 18095, H = `http://127.0.0.1:${PORT}`, B = H + BASE;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'linkhub-'));
let skew = 0;
const req = async (m, url, body, tok) => {
  const r = await fetch(url, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = {}; try { j = t ? JSON.parse(t) : {}; } catch { j = { raw: t }; }
  return { code: r.status, retryAfter: r.headers.get('retry-after'), ...j };
};
const dev = (m, p, b, t) => req(m, B + p, b, t);
const web = (m, p, b) => req(m, H + '/mock' + p, b);
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const key = ensureSigningKey(dir);
  const hub = createHub({ dir, port: PORT, now: () => Date.now() + skew, presenceEvery: 200 });
  await hub.start();
  let n = 0; const ok = s => console.log(`  ✓ ${++n}. ${s}`);

  const a = await dev('POST', '/register', { hw_id: 'AA:01', model: 'desk-pit-esp32', fw: '0.3.0' });
  const b = await dev('POST', '/register', { hw_id: 'BB:02', model: 'desk-sim', fw: 'web' });
  assert.equal(a.code, 201); assert.match(a.pair_code, /^\d{6}$/); assert.equal(a.pair_expires_in, 600); ok('POST /register：device_id、device_secret、6 位配对码、pair_expires_in 600');

  const bad = await dev('POST', '/token', { device_id: a.device_id, device_secret: 'x' });
  assert.equal(bad.code, 401); assert.equal(bad.error.code, 'bad_credentials'); ok('错的密钥 401，错误格式 {error:{code,message}}');
  const t1 = await dev('POST', '/token', { device_id: a.device_id, device_secret: a.device_secret, fw: '0.3.0' });
  assert.ok(t1.access_token); assert.equal(t1.expires_in, 3600); assert.equal(t1.claimed, false); ok('POST /token：1 小时令牌 + claimed:false');
  let ta = t1.access_token;
  const tb = (await dev('POST', '/token', { device_id: b.device_id, device_secret: b.device_secret })).access_token;

  const p2 = await dev('POST', '/pair', null, ta);
  assert.match(p2.pair_code, /^\d{6}$/); assert.notEqual(p2.pair_code, a.pair_code); ok('POST /pair：没认领 → 新配对码（旧的作废）');
  assert.equal((await web('POST', '/claim', { pair_code: a.pair_code })).code, 404); ok('旧配对码不能认领');

  const m0 = await dev('GET', '/me', null, ta);
  assert.equal(m0.device.claimed, false); assert.equal(m0.link, null); assert.ok(m0.server_time); ok('GET /me：device.claimed false、link null、server_time');

  const first = await dev('GET', '/events', null, ta);
  assert.deepEqual(first.events, []); assert.ok(first.cursor); assert.equal(first.linked, false); ok('第一次 GET /events 不带 since：只给 cursor（不回放历史）、linked false');
  let ca = first.cursor;

  assert.equal((await web('POST', '/claim', { pair_code: p2.pair_code, name: '我的' })).code, 200);
  assert.equal((await dev('POST', '/pair', null, ta)).code, 409);
  assert.equal((await dev('POST', '/token', { device_id: a.device_id, device_secret: a.device_secret })).claimed, true); ok('认领后 /pair 409、/token claimed:true');
  await web('POST', '/claim', { pair_code: b.pair_code, name: '他的' });
  const L = await web('POST', '/links', { devices: [a.device_id, b.device_id] });
  assert.equal(L.code, 201);
  const lk = await dev('GET', `/events?since=${ca}&wait=0`, null, ta);
  assert.equal(lk.linked, true); ok('连成一对 → poll 回 linked:true（设备再 GET /me）');
  const me1 = await dev('GET', '/me', null, ta);
  assert.equal(me1.link.peer.name, '他的'); assert.equal(me1.link.presets[1], '吃饭没'); assert.equal(me1.link.dnd_now, false); assert.equal(me1.link.buzzer, true);
  ok('GET /me：peer 名字 / 在线、presets、dnd、dnd_now、buzzer');

  let cb = (await dev('GET', '/events', null, tb)).cursor;
  const lpb = dev('GET', `/events?since=${cb}&wait=25`, null, tb);
  await sleep(100);
  const s1 = await dev('POST', '/events', { id: 'evt_h1', type: 'heart', data: {} }, ta);
  assert.equal(s1.code, 200); assert.equal(s1.sent[0].id, 'evt_h1'); assert.equal(s1.sent[0].dup, false);
  const rb = await lpb; cb = rb.cursor;
  const h = rb.events.find(e => e.type === 'heart');
  assert.equal(h.id, 'evt_h1'); assert.equal(h.from, a.device_id); assert.ok(h.cursor && h.at); assert.equal(h.read_at, null);
  ok('A 发想你（回 sent[]）→ B 挂着的 long-poll 马上收到，事件字段是平的 {cursor,id,type,from,at,data,read_at}');

  const rd = await dev('POST', '/read', { id: 'evt_h1' }, tb); assert.equal(rd.read, 1);
  const ra = await dev('GET', `/events?since=${lk.cursor}&wait=0`, null, ta); ca = ra.cursor;
  assert.ok(ra.events.some(e => e.type === 'read' && e.data.id === 'evt_h1')); ok('POST /read → {read:1}；A 收到 type read');

  const dup = await dev('POST', '/events', { id: 'evt_h1', type: 'heart' }, ta);
  assert.equal(dup.sent[0].dup, true); assert.equal((await dev('GET', `/events?since=${cb}&wait=0`, null, tb)).events.length, 0); ok('同一个 id 再发：dup:true，B 不会收到第二次');

  const batch = await dev('POST', '/events', { events: [{ id: 'evt_p2', type: 'message', data: { preset_id: 1 } }, { id: 'evt_t2', type: 'message', data: { text: '下班了吗' } }] }, ta);
  assert.equal(batch.sent.length, 2);
  const rp = await dev('GET', `/events?since=${cb}&wait=0`, null, tb); cb = rp.cursor;
  assert.equal(rp.events[0].data.preset_id, 1); assert.equal(rp.events[1].data.text, '下班了吗'); ok('批量 {events:[…]} → sent 2 个；preset_id / text 都送到');
  assert.equal((await dev('POST', '/events', { id: 'evt_t3', type: 'message', data: { text: 'x'.repeat(61) } }, ta)).code, 400); ok('超过 60 字 → 400');

  // 勿扰：服务器扣住，结束再给；poll 带 dnd:true
  const nowHM = () => { const d = new Date(Date.now() + skew); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const plus = (hm, m) => { const [h2, mi] = hm.split(':').map(Number); const t = (h2 * 60 + mi + m + 1440) % 1440; return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };
  await web('PATCH', `/links/${L.link.id}`, { settings: { dnd: { on: true, from: plus(nowHM(), -1), to: plus(nowHM(), 30) } } });
  const sc = await dev('GET', `/events?since=${ca}&wait=0`, null, ta); ca = sc.cursor;
  assert.ok(sc.events.some(e => e.type === 'settings_changed')); ok('网页改设置 → settings_changed（设备再 GET /me）');
  await dev('POST', '/events', { id: 'evt_q1', type: 'heart' }, tb);
  const held = await dev('GET', `/events?since=${ca}&wait=0`, null, ta);
  assert.equal(held.dnd, true); assert.ok(!held.events.some(e => e.id === 'evt_q1')); assert.equal((await dev('GET', '/me', null, ta)).link.dnd_now, true);
  ok('勿扰时段：心被服务器扣住，poll 回 dnd:true、/me dnd_now:true');
  await web('PATCH', `/links/${L.link.id}`, { settings: { dnd: { on: false } } });
  const rel = await dev('GET', `/events?since=${held.cursor}&wait=0`, null, ta); ca = rel.cursor;
  assert.ok(rel.events.some(e => e.id === 'evt_q1')); assert.ok(!rel.dnd); ok('勿扰结束 → 扣住的心放出来，不漏');

  // 断线补收
  const before = cb;
  await dev('POST', '/events', { id: 'evt_m4', type: 'message', data: { text: '到家了' } }, ta);
  const back = await dev('GET', `/events?since=${before}&wait=25`, null, tb);
  assert.ok(back.events.some(e => e.data.text === '到家了')); cb = back.cursor; ok('带上次的 cursor 再问 → 补收，不漏');

  // 在线：60 秒内有 long-poll
  assert.equal((await dev('GET', '/me', null, ta)).link.peer.online, true);
  skew += 61e3;
  assert.equal((await dev('GET', '/me', null, ta)).link.peer.online, false); ok('对方 60 秒没 long-poll → /me peer.online false');
  await dev('GET', `/events?since=${cb}&wait=0`, null, tb);
  assert.equal((await dev('GET', '/me', null, ta)).link.peer.online, true); ok('对方再 poll → online true');

  await dev('POST', '/events', { id: 'evt_s5', type: 'status', data: { status: 'meeting' } }, tb);
  const st = await dev('GET', `/events?since=${ca}&wait=0`, null, ta); ca = st.cursor;
  assert.ok(st.events.some(e => e.type === 'status' && e.data.status === 'meeting')); ok('对方改状态「开会」→ 收到 status');

  let hit = null;
  for (let i = 0; i < 31; i++) { const r = await dev('POST', '/events', { id: 'evt_r' + i, type: 'heart' }, ta); if (r.code === 429) hit = r; }
  assert.ok(hit); assert.equal(hit.error.code, 'rate_limited'); assert.ok(hit.retryAfter); ok('每分钟超过 30 个 → 429 + Retry-After');
  for (let i = 0; i < 5; i++) await web('POST', '/claim', { pair_code: '999999' });
  assert.equal((await web('POST', '/claim', { pair_code: '999999' })).code, 429); ok('配对码错 5 次 → 锁');

  const old = hub._db().events.find(e => e.id === 'evt_m4'); const keepAt = old.at; old.at = new Date(Date.now() + skew - 31 * 864e5).toISOString();
  assert.ok(!(await dev('GET', '/events?since=0&wait=0', null, tb)).events.some(e => e.id === 'evt_m4'));
  assert.ok((await web('GET', `/links/${L.link.id}/events`)).events.some(e => e.event.id === 'evt_m4')); old.at = keepAt;
  ok('31 天前的：设备拿不到，记录永久留');

  // ---------- OTA ----------
  assert.equal((await dev('GET', '/firmware?model=desk-pit-esp32&current=0.3.0', null, ta)).code, 204); ok('GET /firmware：没新版 → 204');
  const bin = crypto.randomBytes(300 * 1024); bin[0] = 0xE9; const binFile = path.join(dir, 'app.bin'); fs.writeFileSync(binFile, bin);
  assert.equal((await web('POST', '/firmware', { model: 'desk-pit-esp32', version: '0.4.0', file: binFile, targets: [a.device_id] })).code, 201);
  const fa = await dev('GET', `/events?since=${ca}&wait=0`, null, ta); ca = fa.cursor;
  const fwev = fa.events.find(e => e.type === 'fw_available'); assert.equal(fwev.data.version, '0.4.0'); assert.equal(fwev.data.model, 'desk-pit-esp32');
  ok('发布 0.4.0 只给 A → fw_available {model, version}');
  assert.equal((await dev('GET', '/firmware?model=desk-sim&current=web', null, tb)).code, 204); ok('B 不在名单 → 204');
  const fw = await dev('GET', '/firmware?model=desk-pit-esp32&current=0.3.0', null, ta);
  const got = Buffer.from(await (await fetch(fw.url)).arrayBuffer());   // 下载不带 Authorization
  assert.equal(got.length, fw.size); assert.equal(crypto.createHash('sha256').update(got).digest('hex'), fw.sha256);
  assert.ok(crypto.verify('sha256', got, crypto.createPublicKey(key.publicPem), Buffer.from(fw.sig, 'base64'))); ok('下载（不带令牌）→ size、sha256、签名都对');
  skew += 11 * 60e3; assert.equal((await fetch(fw.url)).status, 404); ok('下载连结 10 分钟后失效');
  ta = (await dev('POST', '/token', { device_id: a.device_id, device_secret: a.device_secret, fw: '0.4.0' })).access_token;
  assert.equal((await web('GET', '/state')).devices.find(d => d.id === a.device_id).fw_ok.version, '0.4.0'); ok('新版开机 /token 报 0.4.0 → 网页显示更新成功');

  const tb2 = (await dev('POST', '/token', { device_id: b.device_id, device_secret: b.device_secret })).access_token;
  assert.equal((await web('DELETE', '/devices/' + b.device_id)).code, 200);
  assert.equal((await dev('GET', '/me', null, tb2)).code, 401);
  assert.equal((await dev('POST', '/token', { device_id: b.device_id, device_secret: b.device_secret })).code, 401);
  assert.equal((await dev('GET', `/events?since=${ca}&wait=0`, null, ta)).linked, false);
  assert.equal((await dev('POST', '/events', { id: 'evt_x9', type: 'heart' }, ta)).error.code, 'not_linked'); ok('解绑 B → B 令牌密钥作废；A 的 poll linked:false、发事件 409 not_linked');

  await hub.stop();
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'linkhub.json'), 'utf8'));
  assert.ok(Object.values(saved.devices).every(d => d.secretHash && !d.secret)); ok('存档只有密钥哈希');
  console.log(`\nLinkHub 测试全部通过（${n} 项）`);
  process.exit(0);
})().catch(e => { console.error('✗ ' + e.stack); process.exit(1); });
