// 外壳预览图：node tools/render_stl.js projects/desk-link/enclosure
// 用 three.js（node_modules 里已有）+ Playwright 自带的 Chromium 画 preview.png
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const dir = path.resolve(process.argv[2] || path.join(ROOT, 'projects/desk-link/enclosure'));

const page = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:#141013;font-family:"Noto Sans CJK SC","PingFang SC",sans-serif;color:#d9c9d0}
.w{display:grid;grid-template-columns:1fr 1fr;width:1400px;height:700px}
.c{position:relative}.c canvas{display:block}
.t{position:absolute;left:0;right:0;top:18px;text-align:center;font-size:20px}
.s{position:absolute;left:0;right:0;bottom:16px;text-align:center;font-size:14px;color:#9b8790}
</style></head><body><div class="w"><div class="c" id="a"><div class="t">拆开：前壳 · 后盖 · 底座</div><div class="s" id="sa"></div></div><div class="c" id="b"><div class="t">装好放在底座上</div><div class="s" id="sb"></div></div></div>
<script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script>
<script type="module">
import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
const info = await (await fetch('/enc/enclosure.json')).json();
const L = new STLLoader();
const load = f => new Promise((r, j) => L.load('/enc/' + f, g => { g.computeVertexNormals(); r(g); }, undefined, j));
function scene(el) {
  const R = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); R.setPixelRatio(2); R.setSize(700, 700); el.appendChild(R.domElement);
  const S = new THREE.Scene(); S.background = new THREE.Color('#141013');
  S.add(new THREE.HemisphereLight(0xffffff, 0x302028, 1.1));
  const d = new THREE.DirectionalLight(0xffffff, 1.6); d.position.set(60, -90, 140); S.add(d);
  const d2 = new THREE.DirectionalLight(0xffc0d0, 0.5); d2.position.set(-80, 60, 40); S.add(d2);
  return { R, S };
}
const mat = c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.55, metalness: 0.05 });
const mesh = (g, c) => new THREE.Mesh(g, mat(c));
// 左：拆开
{
  const { R, S } = scene(document.getElementById('a'));
  const f = mesh(await load('desk_front.stl'), '#efe3e7'); f.rotation.x = -Math.PI / 2; f.position.set(-28, 0, 26);   // 正面朝前
  const b = mesh(await load('desk_back.stl'), '#ff6b85'); b.rotation.x = -Math.PI / 2 + Math.PI; b.position.set(14, 30, 26);  // 内侧朝前看得到电池槽
  const s = mesh(await load('desk_stand.stl'), '#6f6469'); s.position.set(0, -30, 0); s.rotation.z = Math.PI;
  S.add(f, b, s);
  const C = new THREE.PerspectiveCamera(30, 1, 1, 1000); C.position.set(70, -170, 120); C.up.set(0, 0, 1); C.lookAt(-4, 6, 22);
  R.render(S, C);
}
// 右：装好
{
  const { R, S } = scene(document.getElementById('b'));
  S.add(mesh(await load('preview/assembled_body.stl'), '#efe3e7'), mesh(await load('preview/assembled_stand.stl'), '#6f6469'));
  // 屏幕：窗口位置放一块黑玻璃（示意）
  const C = new THREE.PerspectiveCamera(28, 1, 1, 1000); C.position.set(70, -150, 90); C.up.set(0, 0, 1); C.lookAt(0, 0, 24);
  R.render(S, C);
}
const o = info.outer_mm, p = info.parts;
document.getElementById('sa').textContent = '前壳 ' + p['desk_front.stl'].mm.join('×') + ' · 后盖 ' + p['desk_back.stl'].mm.join('×') + ' · 底座 ' + p['desk_stand.stl'].mm.join('×') + ' mm';
document.getElementById('sb').textContent = '外形 ' + o.join(' × ') + ' mm · 后仰 ' + info.tilt_deg + '° · ' + (info.verified ? '已按实物量过' : 'USB/按键位置待实物确认');
window.done = true;
</script></body></html>`;

const MIME = { '.js': 'text/javascript', '.stl': 'model/stl', '.json': 'application/json', '.html': 'text/html' };
const srv = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  let f = null;
  if (u === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(page); }
  if (u.startsWith('/three/')) f = path.join(ROOT, 'node_modules', u.slice(1));
  if (u.startsWith('/enc/')) f = path.join(dir, u.slice(5));
  if (!f || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
});
srv.listen(0, '127.0.0.1', async () => {
  const { chromium } = require('playwright');
  const br = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await (await br.newContext({ viewport: { width: 1400, height: 700 }, deviceScaleFactor: 2 })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await p.goto(`http://127.0.0.1:${srv.address().port}/`);
  await p.waitForFunction('window.done === true', null, { timeout: 30000 }).catch(() => { });
  await p.screenshot({ path: path.join(dir, 'preview.png') });
  await br.close(); srv.close();
  if (errs.length) console.log('页面错误：', errs.join('\n'));
  console.log('preview →', path.join(dir, 'preview.png'));
});
