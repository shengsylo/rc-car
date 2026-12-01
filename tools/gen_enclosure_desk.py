#!/usr/bin/env python3
"""桌面小屏外壳（LL001）：LILYGO T-Display-S3 AMOLED 1.64" + 3.7V 550mAh 602240 锂电池。

三件，给打印工作室：
  desk_front.stl  前壳：屏幕窗口（斜边）、底部 USB-C 口、两侧按键口。正面朝下打印，不用支撑
  desk_back.stl   后盖：电池槽 + 压入式卡边，背面刻一颗心（可加字）。背面朝下打印
  desk_stand.stl  底座：往后仰 15°，前面开线槽（插着 USB 也能放）
用法：
  python3 tools/gen_enclosure_desk.py                 # 输出到 projects/desk-link/enclosure/
  python3 tools/gen_enclosure_desk.py --text "L+J"     # 后盖加字（英文/数字）
  python3 tools/gen_enclosure_desk.py --usb-x 0 --usb-z 6.5 --btn-y 9   # 板子到货量过再改
尺寸来源：板子 28×42×11（LILYGO wiki）、电池 40.7×21.4×5.8（Robotronik 商品图）。
USB-C / 按键的位置官方没写：默认值是猜的（verified=False），板子到了量一次再出正式版。
需要：pip install manifold3d trimesh matplotlib（预览图：node tools/render_stl.js projects/desk-link/enclosure）
"""
import argparse, json, math, os, sys
import numpy as np
from manifold3d import Manifold, CrossSection, JoinType, FillRule

ap = argparse.ArgumentParser()
ap.add_argument('--out', default=os.path.join(os.path.dirname(__file__), '..', 'projects', 'desk-link', 'enclosure'))
ap.add_argument('--text', default='', help='后盖刻字（英文/数字，最多 8 个）')
ap.add_argument('--board', default='28x42x11', help='板子 宽x高x厚（含屏幕）')
ap.add_argument('--battery', default='21.4x40.7x5.8', help='电池 宽x长x厚')
ap.add_argument('--win', default='24x38.5', help='屏幕窗口 宽x高（AMOLED 发光区约 21.8×35.5）')
ap.add_argument('--win-dy', type=float, default=0.0, help='窗口往上偏移（mm）')
ap.add_argument('--usb-x', type=float, default=0.0, help='USB-C 中心离中线（mm，右正）')
ap.add_argument('--usb-z', type=float, default=7.0, help='USB-C 中心离前面板内侧多深（mm）')
ap.add_argument('--btn-y', type=float, default=9.0, help='侧面按键口中心离顶边（mm）')
ap.add_argument('--btn-z', type=float, default=7.0, help='按键口中心离前面板内侧多深（mm）')
ap.add_argument('--tilt', type=float, default=15.0, help='底座后仰角度')
a = ap.parse_args()

BW, BH, BT = map(float, a.board.split('x'))
CW, CL, CT = map(float, a.battery.split('x'))
WW, WH = map(float, a.win.split('x'))
C = 0.4            # 板子四周间隙
WALL, FRONT, BACK = 1.8, 1.6, 1.6
R_OUT = 4.0        # 外圆角
LIP, FIT = 2.4, 0.15   # 后盖卡边深度、配合间隙
SEG = 48

IW, IH = BW + 2 * C, BH + 2 * C                  # 内腔
BAT_POCKET = CT + 0.6
ID = BT + 0.3 + BAT_POCKET                       # 内腔深度（板子 + 电池）
OW, OH = IW + 2 * WALL, IH + 2 * WALL            # 外形
D_FRONT = FRONT + ID                             # 前壳总深（后盖卡进去）
D_TOTAL = D_FRONT + BACK

def rrect(w, h, r):
    r = max(0.01, min(r, w / 2 - 0.01, h / 2 - 0.01))
    return CrossSection.square((w - 2 * r, h - 2 * r), center=True).offset(r, JoinType.Round, circular_segments=SEG)
def slab(w, h, r, z0, z1):
    return Manifold.extrude(rrect(w, h, r), z1 - z0).translate((0, 0, z0))
def box(w, h, d, x=0, y=0, z=0):   # 以 (x,y) 为中心，z 从 z 开始
    return Manifold.cube((w, h, d), center=False).translate((x - w / 2, y - h / 2, z))
def slot(length, width, depth, horiz=True):   # 两头圆的长条孔，沿 z 挤出
    cs = rrect(length, width, width / 2) if horiz else rrect(width, length, width / 2)
    return Manifold.extrude(cs, depth)
def heart_cs(s):
    pts = []
    for i in range(120):
        t = 2 * math.pi * i / 120
        x = 16 * math.sin(t) ** 3
        y = 13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t)
        pts.append((x * s / 32, y * s / 32))
    if sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(pts, pts[1:] + pts[:1])) < 0: pts.reverse()   # 逆时针才是实心
    return CrossSection([pts])
def text_cs(txt, height):
    from matplotlib.textpath import TextPath
    from matplotlib.font_manager import FontProperties
    tp = TextPath((0, 0), txt, size=height, prop=FontProperties(family='DejaVu Sans', weight='bold'))
    polys = [p for p in tp.to_polygons() if len(p) >= 3]
    cs = CrossSection([[(float(x), float(y)) for x, y in p] for p in polys], FillRule.EvenOdd)
    b = cs.bounds()   # (xmin, ymin, xmax, ymax)
    return cs.translate((-(b[0] + b[2]) / 2, -(b[1] + b[3]) / 2))

# ---------------- 前壳（正面在 z=0，往 +z 长）----------------
front = slab(OW, OH, R_OUT, 0, D_FRONT)
front -= slab(IW, IH, R_OUT - WALL, FRONT, D_FRONT + 1)
# 屏幕窗口：外面大一圈、里面刚好，斜边（hull）
win_out = slab(WW + 2.4, WH + 2.4, 3.6, -0.01, 0.01).translate((0, a.win_dy, 0))
win_in = slab(WW, WH, 2.5, FRONT - 0.01, FRONT + 0.01).translate((0, a.win_dy, 0))
front -= Manifold.batch_hull([win_out, win_in])
front -= slab(WW, WH, 2.5, -1, FRONT + 1).translate((0, a.win_dy, 0))
# 底部 USB-C 口（12×7 圆角，插头外壳够大）
usb = Manifold.extrude(rrect(12.0, 7.0, 3.0), WALL + 2).rotate((90, 0, 0)).translate((a.usb_x, -OH / 2 + WALL + 1, FRONT + a.usb_z))
front -= usb
# 两侧按键口（长条，方便用指甲按 BOOT / RST）
for sx in (-1, 1):
    b = Manifold.extrude(rrect(3.0, 9.0, 1.5), WALL + 2).rotate((0, 90, 0)).translate((sx * (OW / 2 + 1) - (WALL + 2 if sx > 0 else 0) + (0 if sx > 0 else 0), OH / 2 - WALL - a.btn_y, FRONT + a.btn_z))
    front -= b
# 卡扣槽：对着后盖的凸点
for sx in (-1, 1):
    front -= box(1.4, 8.0, 1.6, sx * (IW / 2), 0, D_FRONT - LIP * 0.55 - 0.8)
# 板子定位：前面板内侧四个角的小台阶（屏幕玻璃不直接压在面板上）
for sx in (-1, 1):
    for sy in (-1, 1):
        front += box(3.0, 3.0, 0.6, sx * (IW / 2 - 1.5), sy * (IH / 2 - 1.5), FRONT)

# ---------------- 后盖（背面在 z=0；装好后翻过来卡进前壳）----------------
back = slab(OW, OH, R_OUT, 0, BACK)
lip_w, lip_h = IW - 2 * FIT, IH - 2 * FIT
# 卡边：只在两条长边做导轨（电池 40.7mm 要穿过去，整圈卡边会挡住）
RAIL_L = lip_h - 8
for sx in (-1, 1):
    back += box(1.2, RAIL_L, LIP, sx * (lip_w / 2 - 0.6), 0, BACK)
# 电池槽：两条长边挡板，上下由外壳内壁挡（留 ~1mm，贴双面胶）
for sx in (-1, 1):
    back += box(1.2, CL + 1.0, BAT_POCKET, sx * (CW / 2 + 0.5 + 0.6), 0, BACK)
# 卡扣：导轨外侧各一个小凸点，压进前壳内壁的槽
BUMP_Z = BACK + LIP * 0.55
for sx in (-1, 1):
    back += Manifold.sphere(0.6, 24).scale((1, 3, 1)).translate((sx * (lip_w / 2), 0, BUMP_Z))
# 背面刻心（+ 字）：深 0.6
art = heart_cs(14).translate((0, 6 if a.text else 0))
if a.text:
    art = art + text_cs(a.text[:8], 5.0).translate((0, -10))
eng = Manifold.extrude(art.mirror((1, 0)), 0.61).translate((0, 0, -0.01))
if eng.status().name == 'NoError' and eng.volume() > 0: back -= eng   # 镜像：盖子翻过来看是正的

# ---------------- 装起来的样子（用来算底座）----------------
lid_in_place = back.mirror((0, 0, 1)).translate((0, 0, D_TOTAL))     # 后盖翻过来卡进前壳
body = front + lid_in_place
assert (front ^ lid_in_place).volume() < 1.0, '后盖跟前壳干涉'
t = math.radians(a.tilt)
# 本地：x 右、y 上、z 往后 → 世界：x 右、y 往后、z 上；再往后仰 tilt 度
body_w = body.rotate((90, 0, 0)).rotate((0, 0, 180)).rotate((-a.tilt, 0, 0))

# ---------------- 底座 ----------------
SH = 4.0
bb = body_w.bounding_box()            # (xmin, ymin, zmin, xmax, ymax, zmax)
depth_w = bb[4] - bb[1]
SW, SD = OW + 10, depth_w + 16
body_w = body_w.translate((0, -(bb[1] + bb[4]) / 2, SH - bb[2] + 0.05))   # 放在底板上、前后居中
rest_h = OH * 0.5
def make_rest(y):
    return box(SW - 4, 3.0, rest_h, 0, 0, 0).rotate((-a.tilt, 0, 0)).translate((0, y, SH - 1))
# 靠背往前推，推到刚好碰到外壳背面
lo, hi = 0.0, SD / 2 + 10
for _ in range(30):
    mid = (lo + hi) / 2
    if (make_rest(mid) ^ body_w).volume() > 0.01: lo = mid
    else: hi = mid
rest = make_rest(hi + 0.2)
# 托座：外壳底下垫一块，再把外壳的形状挖掉（留 0.3mm）→ 底边刚好卡进去，前面高出 3mm 挡住
bot = body_w ^ box(SW, SD * 3, 14.0, 0, 0, SH - 0.5)
bb2 = bot.bounding_box()
cradle_top = min(bb2[5], SH + D_TOTAL * math.sin(t) + 2.0)   # 前面只高出 2mm，不挡屏幕
cradle = box(SW - 4, (hi + 1.5) - (bb2[1] - 2.4), cradle_top - SH + 1, 0, ((hi + 1.5) + (bb2[1] - 2.4)) / 2, SH - 1)
cradle -= Manifold.batch_hull([body_w.translate((0, 0, -0.3)), body_w.translate((0, 0, 40))])   # 上面空出来，外壳能直接放下去
stand = slab(SW, SD, 5, 0, SH)
stand += rest
stand += cradle
front_y = bb2[1]
# 线槽：USB 插头从外壳底部插进来，线从前面出去
stand -= box(14.0, SD + 2, cradle_top + 2, a.usb_x, 0, 1.6).translate((0, 0, 0)) ^ box(14.0, (hi - 1) - (front_y - SD), 40, a.usb_x, ((hi - 1) + (front_y - SD)) / 2, 1.6)
for sx in (-1, 1):
    for sy in (-1, 1):
        stand -= Manifold.cylinder(0.8, 4.2, 4.2, SEG).translate((sx * (SW / 2 - 6), sy * (SD / 2 - 6), -0.01))
stand = stand ^ box(SW, SD, 200, 0, 0, 0)                  # 靠背不超出底板前后
clash = (stand ^ body_w).volume()
assert clash < 0.5, f'底座跟外壳干涉 {clash:.2f}mm³'

# ---------------- 输出 ----------------
os.makedirs(a.out, exist_ok=True)
import trimesh
def save(m, name):
    mesh = m.to_mesh()
    tm = trimesh.Trimesh(vertices=np.array(mesh.vert_properties)[:, :3], faces=np.array(mesh.tri_verts), process=False)
    assert tm.is_watertight, name + ' 不是封闭实体'
    tm.export(os.path.join(a.out, name))
    return tm
parts = {'desk_front.stl': front, 'desk_back.stl': back, 'desk_stand.stl': stand}
os.makedirs(os.path.join(a.out, 'preview'), exist_ok=True)
extra = {'preview/assembled_body.stl': body_w, 'preview/assembled_stand.stl': stand}
meshes = {k: save(v, k) for k, v in parts.items()}
for k, v in extra.items(): save(v, k)
info = {
    'board': [BW, BH, BT], 'battery': [CW, CL, CT], 'window': [WW, WH, a.win_dy],
    'outer_mm': [round(OW, 1), round(OH, 1), round(D_TOTAL, 1)],
    'usb': {'x': a.usb_x, 'z_from_front_inner': a.usb_z, 'size': [12, 7]},
    'buttons': {'from_top': a.btn_y, 'z_from_front_inner': a.btn_z, 'size': [3, 9]},
    'tilt_deg': a.tilt, 'text': a.text, 'verified': False,
    'note': 'USB-C / 按键位置是猜的：板子到货量过，用 --usb-x --usb-z --btn-y --btn-z 重出再打印',
    'parts': {k: {'mm': [round(float(x), 1) for x in (m.bounds[1] - m.bounds[0])], 'cm3': round(float(m.volume) / 1000, 2)} for k, m in meshes.items()},
    'print': 'PLA 或 PETG，0.2mm 层高，3 圈墙，15% 填充；前壳正面朝下、后盖背面朝下、底座平放，都不用支撑',
}
json.dump(info, open(os.path.join(a.out, 'enclosure.json'), 'w'), ensure_ascii=False, indent=2)
print(json.dumps({k: v for k, v in info.items() if k in ('outer_mm', 'parts')}, ensure_ascii=False))

