# 交接：LotionLink 桌面小屏 → 本机 Claude session

> 2026-12-01 owner 定：项目名 **LotionLink**，不再算 rc 的一部分；留在 rc-car 这个 repo，只共用 RC Studio。tracker 是 `LL001`（以前叫 `RC014`）。

写于 2026-12-01 23:10（MYT），从云端 session 交给 Mac 上的 Claude Code。先读 `CLAUDE.md`（owner 的规则、tracker、安全），再读这份。

## 一句话

两台桌面小屏（以后用 LILYGO T-Display-S3 AMOLED 1.64"，现在先用赛道屏那块 ESP32 + 2.4" 触摸屏做 demo），只连 LotionHub 的 desklink 接口：长按心 1 秒，对方屏 1 秒内亮。
**LotionHub 已经上线**，接口说明：https://lotionhub.com/devkit/desklink.md。
**下一步**：在 Mac 上用 RC Studio 一键装，把固件刷进现在这块赛道屏 ESP32，连正式 LotionHub 跑通。

## 现在的状态（最新 commit 看 `git log`）

| 部分 | 状态 | 位置 |
|---|---|---|
| 固件 v0.3 | 已改成照 desklink.md：平的事件、第一次 poll 不带 since、`/pair`、`claimed`、`/me` 新格式、服务器扣勿扰、错误 `{error:{code,message}}`、HTTPS + `esp_crt_bundle`、OTA 验签 + 回滚。ESP32 编译 79%，主机测试 33/33 | `desk_link/desk_link.ino` |
| 本机替身 LinkHub | 已改成跟 desklink.md 一样（只差网页那部分用 `/mock/*` 代替）。`node linkhub/test.js` 33/33 | `linkhub/hub.js` |
| 虚拟小屏（手机当「他」） | **刚改成新接口，还没跑过测试**：跑一次 `/sim` 认领 + 连一对 + 互发 | `linkhub/sim.html` |
| 控制台（认领 / 连一对 / 勿扰 / 发布 OTA，只本机） | 能用 | `linkhub/console.html`，`http://127.0.0.1:8095/` |
| RC Studio | 设备页有 LinkHub 卡片（开关、小屏连哪个服务器、手机链接）；固件页桌面小屏版本有「发布 OTA」；USB 卡片有「一键装桌面小屏」 | `admin.js`、`studio/src/pages/Hub.tsx` |
| 外壳 3D | 3 件 STL 初稿，USB-C / 按键位置是猜的（`verified:false`），**不要拿去打印** | `projects/desk-link/enclosure/`，`tools/gen_enclosure_desk.py` |
| 方案文件（给 LotionHub 团队） | 已按他们的回复更新 | https://claude.ai/artifact/6Jo2xSyU5zPQ7Y8pR68E5p |
| Tracker | `private/t/LL001-lotionlink/task.json` |  |

## 马上要做：把现在这块 ESP32 连到正式 LotionHub

1. `rcstudio` 开 Studio → 「设备」→ LinkHub 卡片 →「小屏连：… 改」，填
   `https://azvbzirvstheblewgxpq.supabase.co/functions/v1/desklink`，存。
   （空 = 用 Mac 上的 LinkHub 替身；这个设置存在 `~/.rcstudio/secrets.json` 的 `desklinkHub`。）
   可以考虑直接把默认值改成正式地址：`admin.js` 的 `deskHub()`。
2. USB 插赛道屏那块 ESP32 → 型号选「桌面小屏 demo · ESP32 DevKit + 2.4" 触摸屏」（`desk-esp32`）→「一键装桌面小屏」= 编译 → 刷 → USB 写 WiFi + hub 地址。
3. 屏幕显示 6 位配对码 → LotionHub 网页「工具 → 桌面小屏」认领。第二台：手机打开 Mac LinkHub 的 `/sim` **只能连替身**，连正式环境要第二块板，或在 LotionHub 网页上用「网页发送」当对方（`from: "web"`）。
4. 看串口（Studio「看串口」）：`desk: registered …`、`desk: token …`、`desk: hub error …`。`{"t":"info"}` 会印 hub 地址、device id、ota_key。`{"t":"unpair"}` 清掉重新配对，`{"t":"unprov"}` 全清。

### 第一次连正式环境要注意（desklink.md 没写死、我没法测的）

云端这边连不到 lotionhub.com 和 supabase（代理挡），**正式接口一次都没打过**，以下都是照文件猜的，固件已经尽量两种都认：

- `presets` 每一项的格式：字符串，或 `{text}` / `{label}` / `{name}`，都认（`presetText()`）。
- 只给 `preset_id` 的消息 → 用 `/me` 的 presets 显示文字。
- `/register` 回 200 或 201 都当成功。
- 令牌长度不知道（可能是 JWT），buffer 开到 600。`device_id` 48、`device_secret` 128。
- `peer.status` 文件里没有：只从 `status` 事件更新。在不在线看 `/me` 的 `peer.online`（每 5 分钟拉一次 `/me`，没认领时每 20 秒）。
- 认领后连一对：poll 回的 `linked` 变了才再拉 `/me`，最慢约 25 秒画面才换。
- `model` 现在是 `desk-pit-esp32` / `desk-pit-c3`（文件只举了 `desk-s3`），LotionHub 发固件时要用同一个名字。

## OTA 签名：要跟 LotionHub 对一下（还没解决）

- 固件里内置的公钥 = Mac 上 `~/.rcstudio/desklink-ota-key.pem`（ECDSA P-256）对应的公钥。RC Studio 编译 `desk_link` 时自动生成 `ota_pubkey.h` 写进 `.build/`（不进 git，`.gitignore` 有）。没有公钥 = 固件不做 OTA。
- desklink.md 说「管理员在网页上发布固件」，**没说 `sig` 是谁签的**：
  - 如果 LotionHub 用他们自己的私钥签 → 要他们的公钥，换掉固件里的。
  - 如果网页让我们上传 `sig` → 用 `~/.rcstudio/desklink-ota-key.pem` 签（跟 `linkhub/hub.js` 的 `publish()` 一样：`crypto.sign('sha256', bin, key)`，base64 DER）。
  - 原计划是 GitHub Actions 签（私钥放 GitHub Secrets），desklink.md 改成网页发布了，要问清楚。
- 签名不对时设备只会提示「更新失败：签名不对」，**不会刷**，安全。

## Key / 秘密放在哪（只写位置，值不要贴到聊天、日志、tracker、git）

| 东西 | 位置 | 谁用 |
|---|---|---|
| WiFi 名称 / 密码、Studio 管理 token、车的 OTA 密码、`desklinkHub`、`hubAutostart` | Mac `~/.rcstudio/secrets.json`（0600） | `admin.js`、`lib/secrets.js`；输出打码 |
| 小屏 OTA 签名私钥 | Mac `~/.rcstudio/desklink-ota-key.pem`（第一次开 LinkHub 或编译小屏时自动生成） | `linkhub/hub.js` 签、`lib/firmware.js` 取公钥 |
| LinkHub 替身的资料（设备、密钥哈希、事件、发过的固件） | Mac `~/.rcstudio/linkhub.json`、`~/.rcstudio/linkhub-fw/` | `linkhub/hub.js` |
| 小屏自己的 `device_id` / `device_secret` / cursor | 板子 NVS `desk`；WiFi、hub 地址在 NVS `rc` | 固件；密钥不打印 |
| Supabase（tracker 推送、网站） | repo 根目录 `.env`（git-ignored）：`SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY`、`SUPABASE_SECRET_KEY` | 只有 `tools/sb.py`、`tools/tracker.py` |
| https 证书（驾驶端手机陀螺仪） | `~/.rcstudio/certs/` | `server.js` |
| LotionHub | **没有 key**：设备注册不用 key，用配对码认领 |  |

## 怎么 push / 交付

- **本机**：Mac 上直接 `git push`（repo `~/Documents/GitHub/rc-car`，remote `shengsylo/rc-car`，分支 `master`），或用 GitHub Desktop。
- commit 结尾按 `CLAUDE.md` / 系统提示的规则加署名行。
- 不提交：`.env`、`.wifi`、`certs/`、`builds/`、`firmware/*.bin`、`*.pem`、`desk_link/ota_pubkey.h`。
- **owner 本地改的 `projects/red-car/project.json` 不要提交**（一直是 modified 状态，是他的）。
- 改了 `studio/src` 要 `npm run studio:build`，`studio/dist` 一起提交。
- 改了 `tools/ firmware/ pit_display/ studio/ projects/ library/` 要更新 tracker，不然 Stop hook 不让结束。
- 网站（GitHub Pages `shengsylo/rc-car-route`）：`tools/publish.sh` / `tools/build_site.js`，这次没动。
- 云端 session 以前的做法（本机不用）：git bundle → 写进 Mac → `git pull --ff-only .rc.bundle HEAD` → GitHub Desktop push。

## 测试

```bash
node linkhub/test.js                 # 替身接口 33 项（照 desklink.md）
bash desk_link/test/run.sh           # 固件画面 + 逻辑 33 项，不用硬件（out/*.ppm 是截图）
cd studio && npx tsc --noEmit        # Studio 类型检查
python3 tools/gen_enclosure_desk.py && node tools/render_stl.js projects/desk-link/enclosure   # 外壳 + 预览图
```

- 编译固件：Studio「固件」→ 编译 `desk-esp32`，或 `node tools/rc.js build desk-esp32`。库自动装：ArduinoJson、U8g2_for_Adafruit_GFX、Adafruit GFX/BusIO/ST7735&ST7789/ILI9341、XPT2046_Touchscreen。
- 云端编译时 Debian ctags 坏掉，才用 `desk_link/test/mkcpp.py` 自己生成原型。Mac 上 arduino-cli 正常，不用管。
- **Arduino 自动原型的坑**：自定义类型（`struct Conn`、`struct Inc`）要放在第一个函数前面，不然编译错。
- **ArduinoJson 的坑**：`x = doc["a"] | volatileVar` 会取错默认值，先拷到普通变量（`bool c0 = claimed;`）。
- 字库 `u8g2_font_wqy16_t_gb2312` 没有 `·` `✓` `♥`：画面文字别用（测试里有字库检查）。

## 硬件

- **赛道屏 demo**：ESP32 DevKit（VSPI：SCK18 MISO19 MOSI23 CS5 DC4 RST16，触摸 CS17 IRQ27）或 C3 SuperMini。屏是 ST7789（`USE_ILI9341 0`），颜色反了改 `TFT_INVERT`，触摸校准 `TS_MINX…`（跟 `pit_display.ino` 一样）。
- **正式板**：LILYGO T-Display-S3 AMOLED 1.64"（28×42×11 mm，ICNA3311/CO5300 QSPI 280×456，FT3168 触摸 SDA7 SCL6 INT9 RST8，SY6970 充电 I2C，电池电压 GPIO4，深睡 254µA）+ 3.7V 550mAh 602240（40.7×21.4×5.8，带保护板）。都在 Shopee 购物车，owner 自己结账。
  - SY6970 不接电池时 5V 输出不稳：电池一直接着。
  - 资料：https://github.com/Xinyuan-LilyGO/T-Display-AMOLED-1.64
- **还没做**：`desk-s3` 型号（AMOLED 驱动 + FT3168 + 电池电量），等板子到。画面逻辑和网络可以直接用，只换显示/触摸那一层。

## 还要问 owner / 他对象

- 他办公室 WiFi 是哪种：普通密码 / 要网页登录 / 企业账号？后两种要用手机热点或随身路由器。
- 办公室配网页（小屏开热点 `LotionLink-XXXX`，手机输 WiFi）还没做；现在只能 USB 配网。
- 蓝牙走 iPhone：owner 说只是想法，先不做。

## 接下来的顺序（建议）

1. 跑 `/sim` 测试（新接口还没测）。
2. 赛道屏 ESP32 连正式 LotionHub：一键装 → 配对 → LotionHub 网页认领 → 网页发心 → 屏亮 → 屏上长按心 → 网页收到。有问题先看串口。
3. 跟 LotionHub 确认 OTA 签名用谁的 key（见上面），再试一次 OTA（先只发这台）。
4. 板子到：量 USB-C / 按键位置 → `tools/gen_enclosure_desk.py --usb-x … --usb-z … --btn-y …` → 正式 STL → 打印工作室。
5. `desk-s3` 型号、办公室配网页。
