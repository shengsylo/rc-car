/*
 * Desk Link — 情侣桌面小屏 v0.3（RC014）
 *
 * 第一版跑在赛道屏那套硬件上做 demo：ESP32（DevKit 或 C3 SuperMini）+ 2.4" SPI TFT 320x240 + XPT2046 触摸。
 * LILYGO T-Display-S3 AMOLED 1.64" 到货后加 desk-s3 型号（同一套逻辑，换屏幕驱动）。
 *
 * 连 LotionHub 的 desklink（照 https://lotionhub.com/devkit/desklink.md，LotionHub 已经上线）：
 *   正式：https://azvbzirvstheblewgxpq.supabase.co/functions/v1/desklink   本机替身：http://<Mac>:8095/functions/v1/desklink
 *   POST /register → 屏幕显示 6 位配对码 → LotionHub 网页「工具 → 桌面小屏」认领 + 连成一对；没认领时每 10 分钟 POST /pair 换码
 *   POST /token（报 fw，回 claimed）· GET /me · GET /events（第一次不带 since 只拿 cursor）→ ?since=&wait=25（long-poll）
 *   POST /events（heart / message / status）· POST /read · GET /firmware（OTA）· 勿扰由服务器扣住消息（dnd / dnd_now）
 *
 * 画面：长按心 1 秒 = 想你 · 点快捷短句 = 发一句 · 收到 → 全屏显示，点一下回已读 · 「他看到了 14:32」
 *       点右上角换我的状态 · 勿扰时段不亮不响、消息排队 · 断线带 cursor 重问补收
 * 网络在两个后台任务里跑（long-poll 一个、发送一个），画面和触摸不会卡。
 * HTTPS 用 ESP32 自带的整套根证书（esp_crt_bundle），服务器换 CA 也不会断。
 *
 * OTA：开机查一次、之后每 6 小时、收到 fw_available 马上查；勿扰时段不更新。
 *   下载完先对 sha256，再用内置公钥（ECDSA P-256，编译时由 RC Studio 写进 ota_pubkey.h）验签名，两样都对才刷。
 *   新版开机后换令牌成功才标记成功；连续 3 次连不上 → 自动退回旧版。分区 min_spiffs（ota_0 / ota_1 各 1.9MB）。
 *
 * WiFi / 服务器地址经 USB 写进 NVS（RC Studio 一键装，{"t":"prov",...}，多一个 hub 字段），固件里没有密码。
 * device_id / device_secret 存在 NVS「desk」里，只发一次。串口 {"t":"unpair"} 清掉重新配对。
 *
 * 库：ArduinoJson、U8g2_for_Adafruit_GFX（中文字库 wqy16 gb2312）、Adafruit GFX/ST7789/ILI9341、XPT2046_Touchscreen
 */

#include <WiFi.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <ArduinoJson.h>
#include <SPI.h>
#include <Adafruit_GFX.h>
#include <U8g2_for_Adafruit_GFX.h>
#include <XPT2046_Touchscreen.h>
#include <time.h>
#ifndef DESK_HOST
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <Update.h>
#include <esp_ota_ops.h>
#include <mbedtls/sha256.h>
#include <mbedtls/pk.h>
#include <mbedtls/base64.h>
#endif
#if __has_include("ota_pubkey.h")
#include "ota_pubkey.h"            // RC Studio 编译时生成：const char OTA_PUBKEY[] = "-----BEGIN PUBLIC KEY-----..."
#define HAVE_OTA_KEY 1
#else
#define HAVE_OTA_KEY 0             // 没有公钥 → 不做 OTA（宁可不更新，也不刷没验过的固件）
#endif

// ================== 配置 ==================
const char* DESK_VERSION = "0.3.0";
#if CONFIG_IDF_TARGET_ESP32C3        // 型号名：LotionHub 按它发对的固件（C3 和 ESP32 的固件不能混）
const char* MODEL = "desk-pit-c3";
#else
const char* MODEL = "desk-pit-esp32";
#endif
#define USE_ILI9341   0      // 屏幕是 ILI9341 的话改成 1（跟赛道屏一样）
#define TFT_INVERT    1
#define TS_MINX 350
#define TS_MAXX 3750
#define TS_MINY 300
#define TS_MAXY 3800
#define TS_SWAP_XY  0
#define TS_FLIP_X   0
#define TS_FLIP_Y   0
#define BUZZER_PIN  -1       // 有蜂鸣器就填脚位（赛道屏没有）
#define HOLD_MS     1000     // 长按多久算「想你」
#define FW_EVERY_MS (6UL * 3600 * 1000)
// ==========================================

#if CONFIG_IDF_TARGET_ESP32C3
const int P_SCK = 4, P_MISO = 5, P_MOSI = 6, P_TFT_CS = 7, P_DC = 10, P_RST = 20, P_T_CS = 21, P_T_IRQ = 3;
#else
const int P_SCK = 18, P_MISO = 19, P_MOSI = 23, P_TFT_CS = 5, P_DC = 4, P_RST = 16, P_T_CS = 17, P_T_IRQ = 27;
#endif

#if USE_ILI9341
#include <Adafruit_ILI9341.h>
Adafruit_ILI9341 tft(&SPI, P_DC, P_TFT_CS, P_RST);
#else
#include <Adafruit_ST7789.h>
Adafruit_ST7789 tft(&SPI, P_TFT_CS, P_DC, P_RST);
#endif
XPT2046_Touchscreen ts(P_T_CS, P_T_IRQ);
U8G2_FOR_ADAFRUIT_GFX u8;      // 画在屏幕上
U8G2_FOR_ADAFRUIT_GFX u8c;     // 画在 canvas 上（放大 2 倍用）
GFXcanvas1 canvas(300, 20);
Preferences prefs, dprefs;

// 颜色（RGB565，跟 linkhub/sim.html 一样）
#define C_BG    0x1062   // #120d10
#define C_CARD  0x20C4   // #241a20
#define C_LINE  0x3946   // #3a2b33
#define C_INK   0xF75D   // #f6e9ee
#define C_DIM   0x9C32   // #9b8790
#define C_HEART 0xFA6D   // #ff4d6d
#define C_OK    0x4EAF   // #4ade80
#define C_WARN  0xFDE4   // #fbbf24
#define FONT    u8g2_font_wqy16_t_gb2312

// ---------------- 配置 / 状态 ----------------
char cfgSsid[33] = "", cfgPass[65] = "", cfgHost[33] = "", cfgIp[40] = "", cfgHub[120] = "";
bool provisioned = false;
char devId[48] = "", devSecret[128] = "";
char cursorS[40] = "";          // LotionHub 的 cursor 是字符串，不能当数字算
volatile bool claimed = false;
char hubBase[128] = "";          // 例：https://xxx.supabase.co/functions/v1/desklink

enum Screen { SC_BOOT, SC_NOWIFI, SC_CONNECTING, SC_PAIR, SC_CLAIMED, SC_HOME, SC_OVERLAY, SC_OTA };
Screen screen = SC_BOOT;
bool dirty = true;
char statusLine[64] = "";

// link（只在画面任务里改）
bool linked = false;
char peerName[40] = "对方", peerStatus[10] = "free"; bool peerOnline = false;
char myStatus[10] = "free";
char presets[8][40]; int nPresets = 0;
bool dndOn = false, buzzerOn = true;   // 勿扰由服务器算（/me 的 dnd_now、poll 的 dnd），服务器也会扣住消息
char pairCode[8] = "";
char lastId[41] = "", lastLabel[48] = "", lastAt[6] = "", lastReadAt[6] = "";
struct Inc { char id[41]; bool heart; char text[184]; char at[6]; };
const int QMAX = 8; Inc q[QMAX]; int qn = 0;
uint32_t lastClock = 0, toastUntil = 0; char toast[32] = "";
char otaLine[64] = "";

// 两边共用（网络任务写，画面任务读）
volatile bool netUp = false;     // long-poll 正常
volatile bool dndNow = false;    // 画面任务算好给网络任务（勿扰时段不更新固件）

void outPost(const char* path, const String& body);   // 画面 → 网络（排队发送）
#ifndef DESK_HOST
// 自定义类型放在最前面（Arduino 自动生成的函数原型会插在第一个函数前）
extern const uint8_t ca_bundle_start[] asm("_binary_x509_crt_bundle_start");   // ESP-IDF 自带的整套根证书
extern const uint8_t ca_bundle_end[] asm("_binary_x509_crt_bundle_end");

// 每个任务自己一套连线（keep-alive，long-poll 不用每 25 秒重新握手）
struct Conn {
  WiFiClient plain; WiFiClientSecure tls; HTTPClient http;
  Conn() { tls.setCACertBundle(ca_bundle_start, ca_bundle_end - ca_bundle_start); http.setReuse(true); }
  bool begin(const String& url) {
    http.setConnectTimeout(8000);
    return url.startsWith("https://") ? http.begin(tls, url) : http.begin(plain, url);
  }
};
#endif

// ---------------- 小工具 ----------------
void jstrEsc(const char* s, const char* k, char* out, size_t n) {
  char p[20]; snprintf(p, sizeof(p), "\"%s\":\"", k); const char* q = strstr(s, p);
  if (!q) { if (n) out[0] = 0; return; }
  q += strlen(p); size_t i = 0;
  while (*q && *q != '"' && i < n - 1) { if (*q == '\\' && q[1]) q++; out[i++] = *q++; }
  out[i] = 0;
}
void copyStr(char* dst, const char* src, size_t n) { strncpy(dst, src ? src : "", n - 1); dst[n - 1] = 0; }
bool timeOk() { return time(nullptr) > 1700000000; }
void nowHM(char* out) {
  if (!timeOk()) { strcpy(out, "--:--"); return; }
  time_t t = time(nullptr); struct tm tm; localtime_r(&t, &tm); snprintf(out, 6, "%02d:%02d", tm.tm_hour, tm.tm_min);
}
bool inDnd() { return dndOn; }
const char* stLabel(const char* s) {
  if (!strcmp(s, "busy")) return "忙"; if (!strcmp(s, "meeting")) return "开会"; if (!strcmp(s, "off")) return "下班了"; return "有空";
}
void beep(int ms) {
#if BUZZER_PIN >= 0
  if (!buzzerOn) return; tone(BUZZER_PIN, 2600, ms);
#endif
}

// ---------------- 画字 ----------------
// 中文 16px；scale=2 先画到 canvas 再放大（像素块），给「大字显示」用
int textW(const char* s) { return u8.getUTF8Width(s); }
void text(int x, int y, const char* s, uint16_t fg) { u8.setForegroundColor(fg); u8.drawUTF8(x, y, s); }
void textC(int cx, int y, const char* s, uint16_t fg) { text(cx - textW(s) / 2, y, s, fg); }
void textBig(int cx, int y, const char* s, uint16_t fg) {   // y = 顶部
  canvas.fillScreen(0); u8c.setForegroundColor(1); u8c.drawUTF8(0, 16, s);
  int w = min(150, (int)u8c.getUTF8Width(s)); int x0 = cx - w;
  tft.startWrite();
  for (int r = 0; r < 20; r++) {
    int run = -1;
    for (int c = 0; c <= w; c++) {
      bool on = c < w && canvas.getPixel(c, r);
      if (on && run < 0) run = c;
      if (!on && run >= 0) { tft.writeFillRect(x0 + run * 2, y + r * 2, (c - run) * 2, 2, fg); run = -1; }
    }
  }
  tft.endWrite();
}
// UTF-8 按宽度折行：返回行数，lines 里是每行起点
int wrap(const char* s, int maxW, const char** starts, int* lens, int maxLines, int (*measure)(const char*)) {
  int n = 0; const char* p = s;
  while (*p && n < maxLines) {
    const char* q = p; const char* lastFit = p; char buf[200];
    while (*q) {
      int cl = 1; unsigned char c = *q; if (c >= 0xF0) cl = 4; else if (c >= 0xE0) cl = 3; else if (c >= 0xC0) cl = 2;
      int len = q + cl - p; if (len >= (int)sizeof(buf)) break;
      memcpy(buf, p, len); buf[len] = 0;
      if (measure(buf) > maxW) break;
      q += cl; lastFit = q;
    }
    if (lastFit == p) lastFit = p + 1;
    starts[n] = p; lens[n] = lastFit - p; n++; p = lastFit;
  }
  return n;
}
int measure1(const char* s) { return u8.getUTF8Width(s); }
int measure2(const char* s) { return u8c.getUTF8Width(s) * 2; }

void drawHeart(int cx, int cy, int r, uint16_t c) {   // 两个圆 + 一个三角
  tft.fillCircle(cx - r, cy, r, c); tft.fillCircle(cx + r, cy, r, c);
  tft.fillTriangle(cx - 2 * r + 1, cy + r / 3, cx + 2 * r - 1, cy + r / 3, cx, cy + 2 * r + r / 2, c);
}

// ---------------- 画面 ----------------
const int HDR = 26, ZONE_Y = 27, ZONE_H = 133, GRID_Y = 164, BTN_W = 102, BTN_H = 34;
void drawHeader() {
  tft.fillRect(0, 0, 320, HDR, C_BG); tft.drawFastHLine(0, HDR, 320, C_LINE);
  tft.fillCircle(10, 13, 4, peerOnline ? C_OK : C_DIM);
  text(18, 19, peerName, C_INK);
  int x = 22 + textW(peerName);
  text(x, 19, peerOnline ? stLabel(peerStatus) : "离线", C_DIM);
  char hm[6]; nowHM(hm);
  if (netUp) { tft.setTextSize(1); tft.setTextColor(C_DIM); tft.setCursor(286, 9); tft.print(hm); }
  else text(286, 19, "断线", C_WARN);   // 我这边连不上 LotionHub
  // 我的状态（点这里换）
  char mine[24]; snprintf(mine, sizeof(mine), "我:%s", stLabel(myStatus));
  int mw = textW(mine) + 10; tft.fillRoundRect(280 - mw, 4, mw, 18, 9, C_CARD); text(285 - mw, 19, mine, C_DIM);
  if (inDnd()) { char m[16]; snprintf(m, sizeof(m), qn ? "勿扰%d" : "勿扰", qn); text(280 - mw - 6 - textW(m), 19, m, C_WARN); }
}
void drawReceipt() {
  tft.fillRect(0, 140, 320, 22, C_BG);
  if (!lastId[0]) return;
  char s[96];
  if (lastReadAt[0]) snprintf(s, sizeof(s), "%s 看到了 %s", peerName, lastReadAt);
  else snprintf(s, sizeof(s), "%s 已送出 %s", lastLabel, lastAt);
  textC(160, 157, s, lastReadAt[0] ? C_OK : C_DIM);
}
void drawZone(float prog) {
  tft.fillRect(0, ZONE_Y, 320, 113, C_BG);
  drawHeart(160, 66, 19, C_HEART);
  if (toastUntil > millis()) textC(160, 128, toast, C_HEART);
  else textC(160, 128, prog > 0 ? "按住…" : "长按 1 秒 想你", C_DIM);
  tft.fillRoundRect(100, 134, 120, 4, 2, C_CARD);
  if (prog > 0) tft.fillRoundRect(100, 134, (int)(120 * prog), 4, 2, C_HEART);
}
void drawGrid() {
  tft.fillRect(0, GRID_Y, 320, 240 - GRID_Y, C_BG);
  for (int i = 0; i < nPresets && i < 6; i++) {
    int x = 4 + (i % 3) * (BTN_W + 4), y = GRID_Y + (i / 3) * (BTN_H + 4);
    tft.fillRoundRect(x, y, BTN_W, BTN_H, 7, C_CARD);
    // 太长就截掉
    char t[40]; copyStr(t, presets[i], sizeof(t));
    while (textW(t) > BTN_W - 8 && strlen(t) > 3) { int L = strlen(t) - 1; while (L > 0 && ((unsigned char)t[L] & 0xC0) == 0x80) L--; t[L] = 0; }
    textC(x + BTN_W / 2, y + 23, t, C_INK);
  }
}
void drawHome() { tft.fillScreen(C_BG); drawHeader(); drawZone(0); drawReceipt(); drawGrid(); }
void drawCenter(const char* a, const char* b, const char* big) {
  tft.fillScreen(C_BG);
  if (big) {
    tft.setTextColor(C_INK); tft.setTextSize(5);
    int16_t x1, y1; uint16_t w, h; tft.getTextBounds(big, 0, 0, &x1, &y1, &w, &h);
    tft.setCursor(160 - w / 2, 92); tft.print(big);
    textC(160, 80, a, C_DIM); if (b) textC(160, 160, b, C_DIM);
  } else { textC(160, 112, a, C_INK); if (b) textC(160, 138, b, C_DIM); }
}
void drawOverlay() {
  Inc& m = q[0];
  tft.fillScreen(C_BG);
  char who[64];
  if (m.heart) {
    drawHeart(160, 88, 34, C_HEART);
    snprintf(who, sizeof(who), "%s 在想你", peerName); textC(160, 182, who, C_INK);
  } else {
    const char* st[4]; int ln[4]; char line[200];
    int n = wrap(m.text, 300, st, ln, 3, measure2);
    bool big = n <= 3 && !st[n - 1][ln[n - 1]];   // 放大 2 倍放得下才用大字
    if (big) {
      int y0 = 104 - n * 20;
      for (int i = 0; i < n; i++) { memcpy(line, st[i], ln[i]); line[ln[i]] = 0; textBig(160, y0 + i * 40, line, C_INK); }
    } else {
      n = wrap(m.text, 300, st, ln, 4, measure1);
      int y0 = 112 - n * 11;
      for (int i = 0; i < n; i++) { memcpy(line, st[i], ln[i]); line[ln[i]] = 0; textC(160, y0 + i * 22 + 16, line, C_INK); }
    }
  }
  char meta[96];
  snprintf(meta, sizeof(meta), "%s  %s", peerName, m.at); textC(160, 212, meta, C_DIM);
  if (qn > 1) snprintf(meta, sizeof(meta), "点一下回「收到」，还有 %d 条", qn - 1); else copyStr(meta, "点一下回「收到」", sizeof(meta));
  textC(160, 232, meta, C_DIM);
}
void render() {
  if (!dirty) return; dirty = false;
  switch (screen) {
    case SC_NOWIFI: drawCenter("还没配网", "USB 插 Mac，RC Studio 一键装", nullptr); break;
    case SC_CONNECTING: drawCenter(statusLine, nullptr, nullptr); break;
    case SC_PAIR: drawCenter("配对码", "打开 LotionHub「添加设备」", pairCode); textC(160, 182, "输入上面 6 位数，10 分钟有效", C_DIM); break;
    case SC_CLAIMED: drawCenter("已认领", "等网页把两台连成一对", nullptr); break;
    case SC_HOME: drawHome(); break;
    case SC_OVERLAY: drawOverlay(); break;
    case SC_OTA: drawCenter("正在更新固件", otaLine, nullptr); textC(160, 170, "别拔电", C_WARN); break;
    default: break;
  }
}

// ======================= 网络（两个后台任务） =======================
#ifndef DESK_HOST
QueueHandle_t inQ, outQ;        // 网络 → 画面（JSON 字符串）；画面 → 网络（"路径\n内容"）
SemaphoreHandle_t authMx;
char token[600] = ""; volatile bool tokenBad = true; volatile uint32_t tokenAt = 0;   // 令牌长度文件没写，可能是 JWT，留大一点
volatile bool needMe = true, fwDue = false;
bool otaPending = false; int otaFails = 0;
// 让 Arduino 不要自己标记成功：换令牌成功才算（esp_ota_mark_app_valid_cancel_rollback）
bool verifyRollbackLater() { return true; }

void toUi(const String& s) { char* p = strdup(s.c_str()); if (p && xQueueSend(inQ, &p, 0) != pdTRUE) free(p); }
void toUiStatus(const char* t) { JsonDocument d; d["k"] = "status"; d["text"] = t; String s; serializeJson(d, s); toUi(s); }
void outPost(const char* path, const String& body) {
  String m = String(path) + "\n" + body; char* p = strdup(m.c_str());
  if (p && xQueueSend(outQ, &p, 0) != pdTRUE) free(p);
}

bool isTls() { return !strncmp(hubBase, "https://", 8); }
// 返回状态码（<0 = 连不上）
int request(Conn& c, const char* method, const char* path, const String& body, String* resp, bool auth, uint16_t timeoutMs = 10000) {
  String url = String(hubBase) + path;
  if (!c.begin(url)) return -1;
  c.http.setTimeout(timeoutMs);
  c.http.addHeader("Content-Type", "application/json");
  if (auth) { xSemaphoreTake(authMx, portMAX_DELAY); String h = String("Bearer ") + token; xSemaphoreGive(authMx); c.http.addHeader("Authorization", h); }
  int code = !strcmp(method, "POST") ? c.http.POST(body) : c.http.GET();
  if (resp) *resp = code > 0 ? c.http.getString() : "";
  else if (code > 0) c.http.getString();
  if (code < 0) c.http.end(); else c.http.end();
  return code;
}

void forgetDevice() { dprefs.clear(); devId[0] = devSecret[0] = 0; cursorS[0] = 0; tokenBad = true; needMe = true; claimed = false; }
void saveCursor(const char* c) { if (c && *c && strcmp(c, cursorS)) { copyStr(cursorS, c, sizeof(cursorS)); dprefs.putString("cursor", cursorS); } }
void toUiPair(const char* code) { JsonDocument d; d["k"] = "pair"; d["code"] = code; String s; serializeJson(d, s); toUi(s); }

bool registerDevice(Conn& c) {
  JsonDocument d; d["hw_id"] = WiFi.macAddress(); d["model"] = MODEL; d["fw"] = DESK_VERSION;
  String b, r; serializeJson(d, b);
  int code = request(c, "POST", "/register", b, &r, false);
  if (code != 201 && code != 200) { Serial.printf("desk: register %d %s\n", code, r.c_str()); return false; }
  JsonDocument j; if (deserializeJson(j, r)) return false;
  copyStr(devId, j["device_id"] | "", sizeof(devId)); copyStr(devSecret, j["device_secret"] | "", sizeof(devSecret));
  dprefs.putString("id", devId); dprefs.putString("secret", devSecret); dprefs.remove("cursor"); cursorS[0] = 0;
  if (j["pair_code"].is<const char*>()) toUiPair(j["pair_code"]);
  Serial.printf("desk: registered %s\n", devId);   // 密钥不打印
  return true;
}
// 换令牌（同时报 fw 版本）。true = 有令牌
bool doAuth(Conn& c) {
  if (!devId[0]) { toUiStatus("注册中…"); if (!registerDevice(c)) return false; }
  JsonDocument d; d["device_id"] = devId; d["device_secret"] = devSecret; d["fw"] = DESK_VERSION;
  String b, r; serializeJson(d, b);
  int code = request(c, "POST", "/token", b, &r, false);
  if (code == 401) { Serial.println("desk: 密钥作废（被解绑）→ 重新注册"); forgetDevice(); return false; }
  if (code != 200) { Serial.printf("desk: token %d\n", code); return false; }
  JsonDocument j; if (deserializeJson(j, r)) return false;
  xSemaphoreTake(authMx, portMAX_DELAY); copyStr(token, j["access_token"] | "", sizeof(token)); tokenBad = false; tokenAt = millis(); xSemaphoreGive(authMx);
  bool was = claimed; claimed = j["claimed"] | false; if (claimed != was) needMe = true;
  if (otaPending) {   // 新版能连上 /token → 标记成功，取消回滚
    esp_ota_mark_app_valid_cancel_rollback(); otaPending = false; otaFails = 0;
    toUi("{\"k\":\"ota\",\"state\":\"valid\"}"); Serial.println("desk: 新固件确认 OK");
  }
  return true;
}
// 新版开机连不上：记一次；连续 3 次 → 退回旧版
void connectFailed() {
  if (!otaPending) return;
  if (++otaFails >= 3) { Serial.println("desk: 新固件连续 3 次连不上 → 退回旧版"); delay(200); esp_ota_mark_app_invalid_rollback_and_reboot(); }
}

// ---------- OTA ----------
bool verifySig(const uint8_t* hash, const char* sigB64) {
#if HAVE_OTA_KEY
  uint8_t sig[160]; size_t sl = 0;
  if (mbedtls_base64_decode(sig, sizeof(sig), &sl, (const uint8_t*)sigB64, strlen(sigB64)) != 0) return false;
  mbedtls_pk_context pk; mbedtls_pk_init(&pk);
  bool ok = mbedtls_pk_parse_public_key(&pk, (const uint8_t*)OTA_PUBKEY, strlen(OTA_PUBKEY) + 1) == 0
         && mbedtls_pk_verify(&pk, MBEDTLS_MD_SHA256, hash, 32, sig, sl) == 0;
  mbedtls_pk_free(&pk);
  return ok;
#else
  return false;
#endif
}
void otaUi(const char* state, const char* ver, int pct) {
  JsonDocument d; d["k"] = "ota"; d["state"] = state; if (ver) d["version"] = ver; d["p"] = pct; String s; serializeJson(d, s); toUi(s);
}
void checkFirmware(Conn& c) {
  fwDue = false;
  if (!HAVE_OTA_KEY || dndNow) return;
  char path[96]; snprintf(path, sizeof(path), "/firmware?model=%s&current=%s", MODEL, DESK_VERSION);
  String r; int code = request(c, "GET", path, "", &r, true);
  if (code == 401) { tokenBad = true; return; }
  if (code != 200) return;   // 204 = 没新版
  JsonDocument j; if (deserializeJson(j, r)) return;
  String ver = j["version"] | "", url = j["url"] | "", want = j["sha256"] | "", sig = j["sig"] | ""; size_t size = j["size"] | 0;
  if (!url.length() || want.length() != 64 || !sig.length() || !size) return;
  Serial.printf("desk: 新固件 %s（%u bytes）\n", ver.c_str(), (unsigned)size);
  otaUi("download", ver.c_str(), 0);
  Conn dl; if (!dl.begin(url)) { otaUi("fail", "连不上下载地址", 0); return; }
  dl.http.setTimeout(20000);
  int g = dl.http.GET();
  if (g != 200 || (size_t)dl.http.getSize() != size) { dl.http.end(); otaUi("fail", "下载失败", 0); return; }
  if (!Update.begin(size)) { dl.http.end(); otaUi("fail", "空间不够", 0); return; }
  mbedtls_sha256_context sh; mbedtls_sha256_init(&sh); mbedtls_sha256_starts(&sh, 0);
  WiFiClient* st = dl.http.getStreamPtr(); uint8_t buf[2048]; size_t got = 0; int lastPct = -1; uint32_t idle = millis();
  while (got < size) {
    size_t avail = st->available();
    if (!avail) { if (!st->connected() || millis() - idle > 15000) break; delay(2); continue; }
    int n = st->readBytes(buf, min(avail, sizeof(buf)));
    if (n <= 0) continue;
    idle = millis();
    mbedtls_sha256_update(&sh, buf, n);
    if (Update.write(buf, n) != (size_t)n) break;
    got += n;
    int pct = got * 100 / size; if (pct / 10 != lastPct / 10) { lastPct = pct; otaUi("download", ver.c_str(), pct); }
  }
  dl.http.end();
  uint8_t hash[32]; mbedtls_sha256_finish(&sh, hash); mbedtls_sha256_free(&sh);
  char hex[65]; for (int i = 0; i < 32; i++) sprintf(hex + i * 2, "%02x", hash[i]);
  if (got != size) { Update.abort(); otaUi("fail", "下载中断", 0); return; }
  if (want != hex) { Update.abort(); otaUi("fail", "sha256 不对", 0); Serial.println("desk: OTA sha256 不对，不刷"); return; }
  if (!verifySig(hash, sig.c_str())) { Update.abort(); otaUi("fail", "签名不对", 0); Serial.println("desk: OTA 签名不对，不刷"); return; }
  if (!Update.end(true)) { otaUi("fail", "写入失败", 0); return; }
  otaUi("reboot", ver.c_str(), 100); Serial.printf("desk: OTA %s 验证通过，重启\n", ver.c_str());
  delay(1500); ESP.restart();
}

// ---------- long-poll 任务（照 desklink.md：/token → /me → 事件循环）----------
uint32_t nextBackoff(uint32_t b) { return b < 2000 ? 2000 : b < 5000 ? 5000 : b < 10000 ? 10000 : b < 20000 ? 20000 : 30000; }   // 1、2、5、10…最多 30 秒
void pollTask(void*) {
  Conn c; uint32_t backoff = 1000, fwNext = 0, pairNext = 0, meNext = 0; bool wasUp = false, lastLinked = false, lastDnd = false, first = true;
  for (;;) {
    if (WiFi.status() != WL_CONNECTED) {
      netUp = false;
      static uint32_t wifiLost = 0; if (!wifiLost) wifiLost = millis();
      if (millis() - wifiLost > 30000) { wifiLost = 0; connectFailed(); }   // 30 秒连不上 WiFi 也算一次
      vTaskDelay(pdMS_TO_TICKS(500)); continue;
    }
    if ((tokenBad || millis() - tokenAt > 50UL * 60 * 1000) && !doAuth(c)) {   // 令牌每 50 分钟换一次
      netUp = false; connectFailed();
      char m[64]; snprintf(m, sizeof(m), "连不上 LotionHub，%us 后重试", (unsigned)(backoff / 1000)); toUiStatus(m);
      vTaskDelay(pdMS_TO_TICKS(backoff)); backoff = nextBackoff(backoff); continue;
    }
    String r; int code;
    // 还没认领：每 10 分钟换一个新配对码（刚注册的那个已经送到画面）
    if (!claimed && (int32_t)(millis() - pairNext) >= 0) {
      if (first && pairNext == 0) pairNext = millis() + 600000UL;   // 刚注册拿到的码先用着
      else {
        code = request(c, "POST", "/pair", "", &r, true);
        if (code == 401) { tokenBad = true; continue; }
        if (code == 200) { JsonDocument j; if (!deserializeJson(j, r)) toUiPair(j["pair_code"] | ""); pairNext = millis() + 600000UL; }
        else if (code == 409) { claimed = true; needMe = true; }
        else pairNext = millis() + 30000;
      }
    }
    // /me：开机、settings_changed、linked 变了、每 5 分钟（没认领时每 20 秒，认领了马上换画面）
    if (needMe || (int32_t)(millis() - meNext) >= 0) {
      code = request(c, "GET", "/me", "", &r, true);
      if (code == 401) { tokenBad = true; continue; }
      if (code == 200) {
        needMe = false; meNext = millis() + (claimed ? 300000UL : 20000UL);
        JsonDocument j;
        if (!deserializeJson(j, r)) {
          { bool c0 = claimed; claimed = j["device"]["claimed"] | c0; } lastLinked = !j["link"].isNull();
          dndNow = j["link"]["dnd_now"] | false;
          j["k"] = "me"; String s; serializeJson(j, s); toUi(s);
        }
      } else { vTaskDelay(pdMS_TO_TICKS(backoff)); backoff = nextBackoff(backoff); continue; }
    }
    if (fwDue || (int32_t)(millis() - fwNext) >= 0) { fwNext = millis() + FW_EVERY_MS; checkFirmware(c); }
    // 事件：第一次不带 since（只拿 cursor，不回放历史），之后 since=<cursor>&wait=25
    char path[96];
    if (!cursorS[0]) snprintf(path, sizeof(path), "/events");
    else snprintf(path, sizeof(path), "/events?since=%s&wait=25", cursorS);
    code = request(c, "GET", path, "", &r, true, 35000);
    first = false;
    if (code == 401) { tokenBad = true; continue; }
    if (code != 200) {
      netUp = false; if (wasUp) { toUi("{\"k\":\"net\",\"up\":false}"); wasUp = false; }
      uint32_t w = code == 429 ? 10000 : code == 503 ? 3000 : backoff;
      vTaskDelay(pdMS_TO_TICKS(w)); backoff = nextBackoff(backoff); continue;
    }
    backoff = 1000; netUp = true; if (!wasUp) { toUi("{\"k\":\"net\",\"up\":true}"); wasUp = true; }
    JsonDocument j; if (deserializeJson(j, r)) continue;
    bool linked = j["linked"] | false; if (linked != lastLinked) { lastLinked = linked; needMe = true; }
    bool dnd = j["dnd"] | false;
    if (dnd != lastDnd) { lastDnd = dnd; dndNow = dnd; JsonDocument d; d["k"] = "dnd"; d["on"] = dnd; String s; serializeJson(d, s); toUi(s); }
    for (JsonVariant it : j["events"].as<JsonArray>()) {
      const char* t = it["type"] | "";
      if (!strcmp(t, "settings_changed")) needMe = true;
      else if (!strcmp(t, "fw_available")) fwDue = true;
      else { JsonDocument e; e["k"] = "ev"; e["event"] = it; String s; serializeJson(e, s); toUi(s); }
      saveCursor(it["cursor"] | "");
    }
    saveCursor(j["cursor"] | "");
  }
}
// ---------- 发送任务：按顺序发，直到 200（事件 id 自己生成，服务器按 id 去重，重发安全） ----------
void sendTask(void*) {
  Conn c; char* item = nullptr;
  for (;;) {
    if (!item && xQueueReceive(outQ, &item, portMAX_DELAY) != pdTRUE) continue;
    if (tokenBad || WiFi.status() != WL_CONNECTED) { vTaskDelay(pdMS_TO_TICKS(500)); continue; }
    char* nl = strchr(item, '\n'); if (!nl) { free(item); item = nullptr; continue; }
    *nl = 0; String path = item, body = nl + 1; *nl = '\n';
    String r; int code = request(c, "POST", path.c_str(), body, &r, true);
    if (code == 401) { tokenBad = true; continue; }
    if (code < 0 || code >= 500) { vTaskDelay(pdMS_TO_TICKS(2000)); continue; }   // 等网络回来再发同一条
    if (code == 429) { toUi("{\"k\":\"err\",\"error\":\"rate_limited\"}"); vTaskDelay(pdMS_TO_TICKS(10000)); continue; }
    if (code >= 400) {
      JsonDocument e; String ec = "error";
      if (!deserializeJson(e, r)) ec = String((const char*)(e["error"]["code"] | "error"));
      JsonDocument d; d["k"] = "err"; d["error"] = ec; String s; serializeJson(d, s); toUi(s);
      Serial.printf("desk: %s → %d %s\n", path.c_str(), code, r.c_str());
    }
    free(item); item = nullptr;
  }
}
void netStart() {
  inQ = xQueueCreate(24, sizeof(char*)); outQ = xQueueCreate(24, sizeof(char*)); authMx = xSemaphoreCreateMutex();
  const esp_partition_t* run = esp_ota_get_running_partition(); esp_ota_img_states_t st;
  if (esp_ota_get_state_partition(run, &st) == ESP_OK && st == ESP_OTA_IMG_PENDING_VERIFY) { otaPending = true; Serial.println("desk: 新固件第一次开机，等连上 LotionHub 才确认"); }
  else esp_ota_mark_app_valid_cancel_rollback();
  xTaskCreate(pollTask, "poll", 16384, nullptr, 1, nullptr);
  xTaskCreate(sendTask, "send", 10240, nullptr, 1, nullptr);
}
// 画面任务每圈拿网络送来的消息
void uiHandle(const char* json);
void netDrain() { char* p; while (xQueueReceive(inQ, &p, 0) == pdTRUE) { uiHandle(p); free(p); } }
#endif

void hubFromCfg() {
  if (cfgHub[0]) copyStr(hubBase, cfgHub, sizeof(hubBase));
  else {   // 没写 → 用 Mac 上的 linkhub（mDNS 优先，其次 IP）
    String host = cfgIp;
    if (cfgHost[0]) { IPAddress ip = MDNS.queryHost(String(cfgHost), 1500); if (ip != IPAddress(0, 0, 0, 0)) host = ip.toString(); }
    snprintf(hubBase, sizeof(hubBase), "http://%s:8095/functions/v1/desklink", host.c_str());
  }
  size_t L = strlen(hubBase); while (L && hubBase[L - 1] == '/') hubBase[--L] = 0;
}

// ======================= 画面任务：处理网络消息 =======================
// presets 的格式文件没写死：字符串，或 {text}/{label}/{name}，都认
const char* presetText(JsonVariant v) { if (v.is<const char*>()) return v.as<const char*>(); return v["text"] | (v["label"] | (v["name"] | "")); }
void applyMe(JsonVariant m) {
  { bool c0 = claimed; claimed = m["device"]["claimed"] | c0; }
  JsonVariant link = m["link"];
  if (link.isNull()) { linked = false; return; }
  linked = true;
  JsonVariant p = link["peer"];
  copyStr(peerName, p["name"] | "对方", sizeof(peerName)); peerOnline = p["online"] | false;
  if (p["status"].is<const char*>()) copyStr(peerStatus, p["status"], sizeof(peerStatus));
  if (link["presets"].is<JsonArray>()) { nPresets = 0; for (JsonVariant v : link["presets"].as<JsonArray>()) { if (nPresets >= 8) break; copyStr(presets[nPresets++], presetText(v), 40); } }
  dndOn = link["dnd_now"] | false;
  buzzerOn = link["buzzer"] | true;
}
void sendEvent(const char* type, int presetId, const char* status, const char* label) {
  char id[41]; snprintf(id, sizeof(id), "evt_%s%lx%x", devId[0] ? devId + 3 : "x", (unsigned long)millis(), (unsigned)(esp_random() & 0xfff));
  for (char* c = id; *c; c++) if (!isalnum((unsigned char)*c) && *c != '_' && *c != '-') *c = '_';   // id 只能 A–Z a–z 0–9 _ -
  JsonDocument d; d["id"] = id; d["type"] = type;
  JsonObject data = d["data"].to<JsonObject>();
  if (presetId >= 0) data["preset_id"] = presetId;
  if (status) data["status"] = status;
  String b; serializeJson(d, b); outPost("/events", b);
  if (strcmp(type, "status")) { copyStr(lastId, id, sizeof(lastId)); copyStr(lastLabel, label, sizeof(lastLabel)); nowHM(lastAt); lastReadAt[0] = 0; }
}
void sendRead(const char* id) { JsonDocument d; d["id"] = id; String b; serializeJson(d, b); outPost("/read", b); }
// ISO 时间 → epoch（UTC），用来判断是不是刚发的（勿扰扣住后放出来的旧消息不响）
long isoEpoch(const char* s) {
  int y, mo, d, h, mi, se; if (!s || sscanf(s, "%d-%d-%dT%d:%d:%d", &y, &mo, &d, &h, &mi, &se) != 6) return 0;
  y -= mo <= 2; long era = y / 400; long yoe = y - era * 400; long doy = (153 * (mo + (mo > 2 ? -3 : 9)) + 2) / 5 + d - 1; long doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  return (era * 146097 + doe - 719468) * 86400L + h * 3600L + mi * 60L + se;
}
void pushIncoming(JsonVariant ev) {
  const char* id = ev["id"] | "";
  for (int i = 0; i < qn; i++) if (!strcmp(q[i].id, id)) return;   // 去重
  if (qn >= QMAX) { memmove(&q[0], &q[1], sizeof(Inc) * (QMAX - 1)); qn--; }
  Inc& m = q[qn++];
  copyStr(m.id, id, sizeof(m.id)); m.heart = !strcmp(ev["type"] | "", "heart");
  const char* txt = ev["data"]["text"] | "";
  if (!*txt && ev["data"]["preset_id"].is<int>()) { int i = ev["data"]["preset_id"]; txt = i >= 0 && i < nPresets ? presets[i] : "…"; }   // 只给 preset_id：照 /me 的 presets 显示
  copyStr(m.text, txt, sizeof(m.text)); nowHM(m.at);
  long at = isoEpoch(ev["at"] | ""); bool fresh = !timeOk() || !at || labs((long)time(nullptr) - at) < 120;
  if (!inDnd()) { if (screen == SC_HOME) { screen = SC_OVERLAY; dirty = true; if (fresh) beep(m.heart ? 120 : 60); } }
  else if (screen == SC_HOME) drawHeader();
}
void uiHandle(const char* json) {
  JsonDocument m; if (deserializeJson(m, json)) return;
  const char* k = m["k"] | "";
  if (!strcmp(k, "me")) {
    applyMe(m.as<JsonVariant>());
    if (linked) screen = qn && !inDnd() ? SC_OVERLAY : SC_HOME;
    else if (claimed) screen = SC_CLAIMED;
    else if (pairCode[0]) screen = SC_PAIR;
    else { copyStr(statusLine, "等配对码…", sizeof(statusLine)); screen = SC_CONNECTING; }
    dirty = true;
  }
  else if (!strcmp(k, "pair")) { copyStr(pairCode, m["code"] | "", sizeof(pairCode)); if (!linked && !claimed) { screen = SC_PAIR; dirty = true; } }
  else if (!strcmp(k, "ev")) {
    JsonVariant ev = m["event"]; const char* t = ev["type"] | "";
    if (!strcmp(t, "heart") || !strcmp(t, "message")) { if (ev["read_at"].isNull()) pushIncoming(ev); }
    else if (!strcmp(t, "read")) { if (!strcmp(ev["data"]["id"] | "", lastId)) { nowHM(lastReadAt); if (screen == SC_HOME) drawReceipt(); } }
    else if (!strcmp(t, "status")) { copyStr(peerStatus, ev["data"]["status"] | "free", sizeof(peerStatus)); peerOnline = true; if (screen == SC_HOME) drawHeader(); }
  }
  else if (!strcmp(k, "dnd")) { dndOn = m["on"] | false; if (screen == SC_HOME) drawHeader(); }
  else if (!strcmp(k, "net")) { if (screen == SC_HOME) drawHeader(); }
  else if (!strcmp(k, "status")) { copyStr(statusLine, m["text"] | "", sizeof(statusLine)); if (screen == SC_CONNECTING || screen == SC_BOOT) { screen = SC_CONNECTING; dirty = true; } }
  else if (!strcmp(k, "err")) {
    const char* e = m["error"] | "";
    copyStr(toast, !strcmp(e, "rate_limited") ? "慢一点 :)" : !strcmp(e, "not_linked") ? "还没连成一对" : !strcmp(e, "disabled") ? "这个功能被关了" : "发送失败", sizeof(toast));
    toastUntil = millis() + 2000; if (screen == SC_HOME) drawZone(0);
  }
  else if (!strcmp(k, "ota")) {
    const char* st = m["state"] | "";
    if (!strcmp(st, "download")) { snprintf(otaLine, sizeof(otaLine), "更新到 %s：%d%%", (const char*)(m["version"] | ""), (int)(m["p"] | 0)); screen = SC_OTA; dirty = true; }
    else if (!strcmp(st, "reboot")) { copyStr(otaLine, "验证通过，重启中…", sizeof(otaLine)); screen = SC_OTA; dirty = true; }
    else if (!strcmp(st, "fail")) { snprintf(toast, sizeof(toast), "更新失败：%s", (const char*)(m["version"] | "")); toastUntil = millis() + 4000; screen = linked ? SC_HOME : SC_CONNECTING; dirty = true; }
    else if (!strcmp(st, "valid")) { copyStr(toast, "更新成功", sizeof(toast)); toastUntil = millis() + 3000; if (screen == SC_HOME) drawZone(0); }
  }
}

// ---------------- 触摸 ----------------
bool readTouch(int& x, int& y) {
  if (!ts.touched()) return false;
  TS_Point p = ts.getPoint();
  if (p.z < 200) return false;
  int rx = p.x, ry = p.y;
  if (TS_SWAP_XY) { int t = rx; rx = ry; ry = t; }
  x = map(rx, TS_MINX, TS_MAXX, 0, 320); y = map(ry, TS_MINY, TS_MAXY, 0, 240);
  if (TS_FLIP_X) x = 320 - x;
  if (TS_FLIP_Y) y = 240 - y;
  x = constrain(x, 0, 319); y = constrain(y, 0, 239);
  return true;
}
bool down = false; uint32_t downAt = 0, upAt = 0, lostAt = 0; int downX = 0, downY = 0; bool holdFired = false; float lastProg = -1;
void handleTouch() {
  int x, y; bool t = readTouch(x, y);
  uint32_t now = millis();
  if (t) lostAt = 0;
  if (t && !down && now - upAt > 120) { down = true; downAt = now; downX = x; downY = y; holdFired = false; }
  if (down && screen == SC_HOME && downY > ZONE_Y && downY < GRID_Y - 4 && !holdFired) {
    float prog = t ? min(1.0f, (now - downAt) / (float)HOLD_MS) : 0;
    if (fabs(prog - lastProg) > 0.08 || (prog == 0 && lastProg != 0)) { drawZone(prog); lastProg = prog; }
    if (prog >= 1) {
      holdFired = true; lastProg = -1;
      if (linked) { sendEvent("heart", -1, nullptr, "想你"); copyStr(toast, netUp ? "已送出" : "断线中，连上就送", sizeof(toast)); }
      else copyStr(toast, "还没连上", sizeof(toast));
      toastUntil = now + 1400; drawZone(0); drawReceipt(); beep(30);
    }
  }
  if (!t && down) {
    // 有些 XPT2046 会偶尔漏读一次：松开 60ms 内又按到算没松开
    if (!lostAt) { lostAt = now; return; } if (now - lostAt < 60) return; lostAt = 0;
    down = false; upAt = now;
    uint32_t held = now - downAt;
    if (screen == SC_OVERLAY) {
      if (qn) { sendRead(q[0].id); memmove(&q[0], &q[1], sizeof(Inc) * (QMAX - 1)); qn--; }
      screen = qn && !inDnd() ? SC_OVERLAY : SC_HOME; dirty = true; return;
    }
    if (screen != SC_HOME) return;
    if (downY > ZONE_Y && downY < GRID_Y - 4) {
      if (!holdFired && held < HOLD_MS) { copyStr(toast, "要按住 1 秒哦", sizeof(toast)); toastUntil = now + 1200; }
      lastProg = -1; drawZone(0); return;
    }
    if (downY < HDR && downX > 180 && downX < 282) {   // 我的状态
      const char* order[] = { "free", "busy", "meeting", "off" }; int i = 0;
      for (int k = 0; k < 4; k++) if (!strcmp(myStatus, order[k])) i = k;
      copyStr(myStatus, order[(i + 1) % 4], sizeof(myStatus));
      if (linked) sendEvent("status", -1, myStatus, nullptr);
      drawHeader(); return;
    }
    if (downY >= GRID_Y) {
      int col = (downX - 4) / (BTN_W + 4), row = (downY - GRID_Y) / (BTN_H + 4), i = row * 3 + col;
      if (col >= 0 && col < 3 && i < nPresets && i < 6) {
        int bx = 4 + col * (BTN_W + 4), by = GRID_Y + row * (BTN_H + 4);
        tft.drawRoundRect(bx, by, BTN_W, BTN_H, 7, C_HEART);
        if (linked) { sendEvent("message", i, nullptr, presets[i]); copyStr(toast, netUp ? "已送出" : "断线中，连上就送", sizeof(toast)); }
        else copyStr(toast, "还没连上", sizeof(toast));
        toastUntil = now + 1200; drawZone(0); drawReceipt(); delay(120); drawGrid(); beep(20);
      }
    }
  }
}

// ---------------- NVS 配网（串口，跟车/赛道屏同一套） ----------------
void loadNvs() {
  prefs.begin("rc", false);
  prefs.getString("ssid", cfgSsid, sizeof(cfgSsid)); prefs.getString("pass", cfgPass, sizeof(cfgPass));
  prefs.getString("host", cfgHost, sizeof(cfgHost)); prefs.getString("ip", cfgIp, sizeof(cfgIp));
  prefs.getString("hub", cfgHub, sizeof(cfgHub));
  provisioned = strlen(cfgSsid) > 0;
  dprefs.begin("desk", false);
  dprefs.getString("id", devId, sizeof(devId)); dprefs.getString("secret", devSecret, sizeof(devSecret));
  dprefs.getString("cursor", cursorS, sizeof(cursorS));
}
void printInfo(const char* tag) {
  Serial.printf("RC:%s {\"role\":\"desk\",\"fw\":\"%s\",\"model\":\"%s\",\"mac\":\"%s\",\"soc\":\"%s\",\"prov\":%s,\"ssid\":\"%s\",\"ip\":\"%s\",\"hub\":\"%s\",\"device\":\"%s\",\"linked\":%s,\"ota_key\":%s}\n",
    tag, DESK_VERSION, MODEL, WiFi.macAddress().c_str(), CONFIG_IDF_TARGET, provisioned ? "true" : "false", cfgSsid, WiFi.localIP().toString().c_str(), hubBase, devId, linked ? "true" : "false", HAVE_OTA_KEY ? "true" : "false");
}
void serialPoll() {
  static char line[400]; static size_t n = 0;
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r') continue;
    if (c != '\n') { if (n < sizeof(line) - 1) line[n++] = c; continue; }
    line[n] = 0; n = 0;
    if (line[0] != '{') continue;
    char t[12] = ""; jstrEsc(line, "t", t, sizeof(t));
    if (!strcmp(t, "prov")) {
      char v[120];
      jstrEsc(line, "ssid", v, 33); if (!v[0]) { Serial.println("RC:PROV ERR no ssid"); continue; }
      prefs.putString("ssid", v);
      jstrEsc(line, "pass", v, 65); prefs.putString("pass", v);
      jstrEsc(line, "host", v, 33); prefs.putString("host", v);
      jstrEsc(line, "ip", v, 40); prefs.putString("ip", v);
      jstrEsc(line, "hub", v, 120); prefs.putString("hub", v);
      Serial.println("RC:PROV OK 已保存，重启"); Serial.flush(); delay(300); ESP.restart();
    } else if (!strcmp(t, "info")) printInfo("INFO");
    else if (!strcmp(t, "unprov")) { prefs.clear(); dprefs.clear(); Serial.println("RC:UNPROV OK"); Serial.flush(); delay(300); ESP.restart(); }
    else if (!strcmp(t, "unpair")) { dprefs.clear(); Serial.println("RC:UNPAIR OK 重新配对"); Serial.flush(); delay(300); ESP.restart(); }
  }
}

#ifndef DESK_HOST
void setup() {
  Serial.begin(115200);
  loadNvs();
#if BUZZER_PIN >= 0
  pinMode(BUZZER_PIN, OUTPUT);
#endif
  SPI.begin(P_SCK, P_MISO, P_MOSI);
#if USE_ILI9341
  tft.begin();
#else
  tft.init(240, 320);
#endif
  tft.setRotation(1);
  tft.invertDisplay(TFT_INVERT);
  ts.begin(SPI); ts.setRotation(1);
  u8.begin(tft); u8.setFont(FONT); u8.setFontMode(1);
  u8c.begin(canvas); u8c.setFont(FONT); u8c.setFontMode(1);

  if (!provisioned) {
    esp_ota_mark_app_valid_cancel_rollback();
    screen = SC_NOWIFI; dirty = true; render();
    uint32_t last = 0;
    while (true) { serialPoll(); if (millis() - last > 3000) { last = millis(); Serial.println("RC:PROV?"); } delay(10); }
  }
  copyStr(statusLine, "连 WiFi…", sizeof(statusLine)); screen = SC_CONNECTING; dirty = true; render();
  WiFi.mode(WIFI_STA); WiFi.setSleep(false); WiFi.setAutoReconnect(true);
  WiFi.begin(cfgSsid, cfgPass);
  uint32_t t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 20000) { serialPoll(); delay(200); }
  configTzTime("MYT-8", "pool.ntp.org", "time.google.com");   // 马来西亚 UTC+8：时间、勿扰时段
  MDNS.begin("desklink");
  hubFromCfg();
  printInfo("READY");
  copyStr(statusLine, "连 LotionHub…", sizeof(statusLine)); dirty = true;
  netStart();
}

void loop() {
  serialPoll();
  netDrain();
  uint32_t now = millis();
  if (WiFi.status() != WL_CONNECTED && screen != SC_CONNECTING && screen != SC_OTA && !linked) { copyStr(statusLine, "WiFi 断了，重连中…", sizeof(statusLine)); screen = SC_CONNECTING; dirty = true; }
  handleTouch();
  if (now - lastClock > 20000) {   // 每 20 秒：时钟、勿扰结束后放出排队的消息
    lastClock = now;
    if (screen == SC_HOME) { if (qn && !inDnd()) { screen = SC_OVERLAY; dirty = true; beep(60); } else drawHeader(); }
  }
  if (toastUntil && now > toastUntil) { toastUntil = 0; if (screen == SC_HOME && !down) drawZone(0); }
  render();
  delay(5);
}
#endif
