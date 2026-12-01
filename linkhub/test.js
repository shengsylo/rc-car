// LinkHub 自动测试：node linkhub/test.js
// 照 LotionHub 的 desklink 接口：注册 → 认领 → 连成一对 → long-poll 收事件 → 已读 → 去重 → 补收 → 在线/离线
// → 勿扰/短句 → 限流 → OTA（发布、只发指定设备、sha256 + 签名、下载连结过期、版本上报）→ 解绑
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
  return { code: r.status, ...j };
};
const dev = (m, p, b, t) => req(m, B + p, b, t);
const web = (m, p, b) => req(m, H + '/mock' + p, b);
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const key = ensureSigningKey(dir);
  const hub = createHub({ dir, port: PORT, now: () => Date.now() + skew, presenceEvery: 200 });
  await hub.start();
  let n = 0; const ok = s => console.log(`  ✓ ${++n}. ${s}`);

  const a = await dev('POST', '/register', { hw_id: 'AA:01', model: 'desk-pit', fw: '0.2.0' });
  const b = await dev('POST', '/register', { hw_id: 'BB:02', model: 'desk-sim', fw: 'web' });
  assert.equal(a.code, 201); assert.match(a.pair_code, /^\d{6}$/); assert.ok(a.device_secret); ok('POST /register：device_id、device_secret（只给一次）、6 位配对码');

  assert.equal((await dev('POST', '/token', { device_id: a.device_id, device_secret: 'x' })).code, 401);
  const ta = (await dev('POST', '/token', { device_id: a.device_id, device_secret: a.device_secret, fw: '0.2.0' })).access_token;
  const tb = (await dev('POST', '/token', { device_id: b.device_id, device_secret: b.device_secret })).access_token;
  assert.ok(ta && tb); ok('POST /token：密钥换 1 小时令牌；错的 401');

  const m0 = await dev('GET', '/me', null, ta);
  assert.equal(m0.link, null); assert.equal(m0.pair_code, a.pair_code); ok('GET /me：没认领 → 配对码');

  // long-poll：等着，认领后马上回 link_changed
  const t0 = Date.now();
  const lp = dev('GET', `/events?since=${m0.cursor}&wait=25`, null, ta);
  await sleep(150);
  assert.equal((await web('POST', '/claim', { pair_code: '000000' })).code, 404);
  assert.equal((await web('POST', '/claim', { pair_code: a.pair_code, name: '我的' })).code, 200);
  const r1 = await lp;
  assert.equal(r1.events[0].event.type, 'link_changed'); assert.ok(Date.now() - t0 < 2000); ok(`long-poll 挂着，网页认领 → ${Date.now() - t0}ms 内回 link_changed`);
  await web('POST', '/claim', { pair_code: b.pair_code, name: '他的' });

  const L = await web('POST', '/links', { devices: [a.device_id, b.device_id] });
  assert.equal(L.code, 201); ok('连成一对');
  let ca = r1.cursor;
  const drain = async (tok, since) => { const r = await dev('GET', `/events?since=${since}&wait=0`, null, tok); return r; };
  let ra = await drain(ta, ca); ca = ra.cursor;
  assert.ok(ra.events.some(e => e.event.type === 'link_changed'));
  const me1 = await dev('GET', '/me', null, ta);
  assert.equal(me1.link.peer.name, '他的'); ok('收到 link_changed → GET /me 拿到对方名字、短句、勿扰');

  let cb = (await dev('GET', '/me', null, tb)).cursor;
  const lpb = dev('GET', `/events?since=${cb}&wait=25`, null, tb);
  await sleep(100);
  const s1 = await dev('POST', '/events', { id: 'evt_h1', type: 'heart', data: {} }, ta);
  assert.equal(s1.code, 200);
  const rb = await lpb; cb = rb.cursor;
  const h = rb.events.find(e => e.event.type === 'heart');
  assert.equal(h.event.id, 'evt_h1'); assert.equal(h.event.from, a.device_id); ok('A 发想你 → B 挂着的 long-poll 马上收到');

  assert.equal((await dev('POST', '/read', { id: 'evt_h1' }, tb)).code, 200);
  ra = await drain(ta, ca); ca = ra.cursor;
  const rd = ra.events.find(e => e.event.type === 'read'); assert.equal(rd.event.data.id, 'evt_h1'); ok('POST /read → A 收到 read（他看到了）');

  const dup = await dev('POST', '/events', { id: 'evt_h1', type: 'heart' }, ta);
  assert.equal(dup.dup, true); assert.equal((await drain(tb, cb)).events.length, 0); ok('同一个 id 再发：服务器去重，B 不会收到第二次');

  await dev('POST', '/events', { id: 'evt_p2', type: 'message', data: { preset_id: 1 } }, ta);
  const rp = await drain(tb, cb); cb = rp.cursor; assert.equal(rp.events[0].event.data.text, '吃饭没'); ok('预设短句 preset_id 1 → 「吃饭没」');
  assert.equal((await dev('POST', '/events', { id: 'evt_t3', type: 'message', data: { text: 'x'.repeat(61) } }, ta)).code, 400); ok('超过 60 字 → 400');
  assert.equal((await dev('POST', '/events', { id: 'evt_d1', type: 'doodle', data: { strokes: [[1, 2, 3, 4]] } }, ta)).code, 200);
  assert.equal((await dev('POST', '/events', { id: 'evt_d2', type: 'doodle', data: { strokes: [new Array(5000).fill(123)] } }, ta)).code, 400); ok('涂鸦 ≤ 16KB 收，超过 400');

  // 断线补收：B 不在的时候 A 发，B 回来带 cursor 拿到
  const before = cb;
  await dev('POST', '/events', { id: 'evt_m4', type: 'message', data: { text: '下班了吗' } }, ta);
  const back = await dev('GET', `/events?since=${before}&wait=25`, null, tb);
  assert.ok(back.events.some(e => e.event.data.text === '下班了吗')); cb = back.cursor; ok('带 cursor 再问 → 补收断线期间的「下班了吗」，不漏');

  // 在线 / 离线：60 秒没 poll = 离线
  assert.equal((await dev('GET', '/me', null, ta)).link.peer.online, true);
  skew += 61e3; await sleep(400);
  const ra2 = await drain(ta, ca); ca = ra2.cursor;
  assert.ok(ra2.events.some(e => e.event.type === 'presence' && e.event.data.peer.online === false)); ok('B 60 秒没 long-poll → A 收到 presence 离线');
  await drain(tb, cb); await sleep(400);
  const ra3 = await drain(ta, ca); ca = ra3.cursor;
  assert.ok(ra3.events.some(e => e.event.type === 'presence' && e.event.data.peer.online === true)); ok('B 再 poll → A 收到 presence 上线');

  await dev('POST', '/events', { id: 'evt_s5', type: 'status', data: { status: 'meeting' } }, tb);
  const ra4 = await drain(ta, ca); ca = ra4.cursor; assert.ok(ra4.events.some(e => e.event.type === 'status' && e.event.data.status === 'meeting')); ok('B 改状态「开会」→ A 收到');

  assert.equal((await web('PATCH', `/links/${L.link.id}`, { settings: { dnd: { on: true, from: '23:00', to: '07:30' }, presets: ['想你', '收工'] } })).code, 200);
  const ra5 = await drain(ta, ca); ca = ra5.cursor; const sc = ra5.events.find(e => e.event.type === 'settings_changed');
  assert.equal(sc.event.data.settings.dnd.from, '23:00'); ok('网页改勿扰 / 短句 → settings_changed');

  let hit = false;
  for (let i = 0; i < 31; i++) { const r = await dev('POST', '/events', { id: 'evt_r' + i, type: 'heart' }, ta); if (r.code === 429) hit = true; }
  assert.ok(hit); ok('每分钟超过 30 个事件 → 429');
  for (let i = 0; i < 5; i++) await web('POST', '/claim', { pair_code: '999999' });
  assert.equal((await web('POST', '/claim', { pair_code: '999999' })).code, 429); ok('配对码错 5 次 → 锁');

  // 30 天：设备只拿最近 30 天，记录永久留
  const old = hub._db().events.find(e => e.id === 'evt_m4'); const keepAt = old.at; old.at = new Date(Date.now() - 31 * 864e5).toISOString();
  assert.ok(!(await dev('GET', '/events?since=0&wait=0', null, tb)).events.some(e => e.event.id === 'evt_m4'));
  assert.ok((await web('GET', `/links/${L.link.id}/events`)).events.some(e => e.event.id === 'evt_m4')); old.at = keepAt;
  ok('31 天前的互动：设备拿不到，网页历史还在（永久保存）');

  // ---------- OTA ----------
  assert.equal((await dev('GET', '/firmware?model=desk-pit&current=0.2.0', null, ta)).code, 204); ok('GET /firmware：没新版 → 204');
  const bin = crypto.randomBytes(300 * 1024); bin[0] = 0xE9; const binFile = path.join(dir, 'app.bin'); fs.writeFileSync(binFile, bin);
  const pubd = await web('POST', '/firmware', { model: 'desk-pit', version: '0.3.0', file: binFile, targets: [a.device_id] });
  assert.equal(pubd.code, 201);
  const ra6 = await drain(ta, ca); ca = ra6.cursor; assert.ok(ra6.events.some(e => e.event.type === 'fw_available')); ok('发布 0.3.0 只给 A → A 收到 fw_available');
  assert.equal((await dev('GET', '/firmware?model=desk-sim&current=web', null, tb)).code, 204); ok('B 不在名单 → 204（先发指定设备，没问题再发全部）');
  const fw = await dev('GET', '/firmware?model=desk-pit&current=0.2.0', null, ta);
  assert.equal(fw.version, '0.3.0'); assert.equal(fw.size, bin.length);
  const got = Buffer.from(await (await fetch(fw.url)).arrayBuffer());
  assert.equal(crypto.createHash('sha256').update(got).digest('hex'), fw.sha256);
  assert.ok(crypto.verify('sha256', got, crypto.createPublicKey(key.publicPem), Buffer.from(fw.sig, 'base64'))); ok('下载 → sha256 对、公钥验签名对');
  const bad = Buffer.from(got); bad[100] ^= 1;
  assert.ok(!crypto.verify('sha256', bad, crypto.createPublicKey(key.publicPem), Buffer.from(fw.sig, 'base64'))); ok('改 1 个 bit → 签名不对（设备不会刷）');
  skew += 11 * 60e3; assert.equal((await fetch(fw.url)).status, 404); ok('下载连结 10 分钟后失效');
  await dev('POST', '/token', { device_id: a.device_id, device_secret: a.device_secret, fw: '0.3.0' });
  const st = await web('GET', '/state'); const da = st.devices.find(d => d.id === a.device_id);
  assert.equal(da.fw, '0.3.0'); assert.equal(da.fw_ok.version, '0.3.0'); ok('新版开机换令牌报 0.3.0 → 网页显示更新成功');
  assert.equal((await dev('GET', '/firmware?model=desk-pit&current=0.3.0', null, ta)).code, 204); ok('已经是最新 → 204');

  // 解绑
  const tb2 = (await dev('POST', '/token', { device_id: b.device_id, device_secret: b.device_secret })).access_token;
  assert.equal((await web('DELETE', '/devices/' + b.device_id)).code, 200);
  assert.equal((await dev('GET', '/me', null, tb2)).code, 401);
  assert.equal((await dev('POST', '/token', { device_id: b.device_id, device_secret: b.device_secret })).code, 401);
  const ra7 = await drain(ta, ca); assert.ok(ra7.events.some(e => e.event.type === 'link_changed' && e.event.data.linked === false)); ok('解绑 B → 令牌和密钥马上作废，A 收到 link_changed');

  await hub.stop();
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'linkhub.json'), 'utf8'));
  assert.ok(Object.values(saved.devices).every(d => d.secretHash && !d.secret)); ok('存档只有密钥哈希');
  console.log(`\nLinkHub 测试全部通过（${n} 项）`);
  process.exit(0);
})().catch(e => { console.error('✗ ' + e.stack); process.exit(1); });
