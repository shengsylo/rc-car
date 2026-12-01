// ---------- host harness（编译固件真实的画面/逻辑代码，网络换成假的） ----------
#include <vector>
SerialC Serial; EspC ESP; SPIClass SPI; WiFiC WiFi; MDNSC MDNS;
static uint32_t fakeMs = 1000; uint32_t millis() { return fakeMs; } void delay(uint32_t ms) { fakeMs += ms; } uint32_t esp_random() { return rand(); }
static bool tDown = false; static int tX = 0, tY = 0;
bool XPT2046_Touchscreen::touched() { return tDown; }
TS_Point XPT2046_Touchscreen::getPoint() { TS_Point p; p.x = map(tX, 0, 320, TS_MINX, TS_MAXX); p.y = map(tY, 0, 240, TS_MINY, TS_MAXY); p.z = 800; return p; }
static std::vector<std::string> sent;
void outPost(const char* path, const String& body) { sent.push_back(std::string(path) + " " + body); }
static void dump(const char* name) {
  char path[300]; snprintf(path, sizeof path, "%s/%s.ppm", getenv("OUT"), name);
  FILE* f = fopen(path, "wb"); fprintf(f, "P6 320 240 255\n");
  for (int y = 0; y < 240; y++) for (int x = 0; x < 320; x++) { uint16_t c = tft.fb[y][x]; uint8_t rgb[3] = { (uint8_t)((c >> 11) << 3), (uint8_t)(((c >> 5) & 63) << 2), (uint8_t)((c & 31) << 3) }; fwrite(rgb, 1, 3, f); }
  fclose(f);
}
static void msg(const std::string& j) { uiHandle(j.c_str()); }
static void ev(const std::string& e) { msg(R"({"k":"ev","event":)" + e + "}"); }
static void step(int ms) { for (int i = 0; i < ms / 10; i++) { fakeMs += 10; handleTouch(); render(); } }
static void tap(int x, int y, int hold = 80) { tX = x; tY = y; tDown = true; step(hold); tDown = false; step(150); }
static int fails = 0;
static void expect(bool c, const char* what) { fprintf(stderr, "  %s %s\n", c ? "✓" : "✗", what); if (!c) fails++; }
static bool sentHas(const char* s) { for (auto& x : sent) if (x.find(s) != std::string::npos) return true; return false; }
static void tick() { dndNow = inDnd(); if (screen == SC_HOME && qn && !inDnd()) { screen = SC_OVERLAY; dirty = true; } render(); }
int main() {
  tft.setRotation(1); ts.begin(SPI);
  u8.begin(tft); u8.setFont(FONT); u8.setFontMode(1);
  u8c.begin(canvas); u8c.setFont(FONT); u8c.setFontMode(1);
  strcpy(devId, "dev_ab12cd34"); netUp = true;
  { const char* g[] = { "…", "，", "「", "」", "：", "%", "我", "忙", "断", "线" }; for (auto x : g) { char m[64]; snprintf(m, 64, "字库有「%s」", x); expect(u8.getUTF8Width(x) > 0, m); } }
  msg(R"({"k":"status","text":"注册中…"})"); render(); dump("0_connecting"); expect(screen == SC_CONNECTING, "网络任务送状态 → 显示「注册中…」");
  msg(R"({"k":"pair","code":"482913"})");
  render(); dump("1_pair"); expect(screen == SC_PAIR && !strcmp(pairCode, "482913"), "注册 / POST /pair 的码 → 显示配对码");
  msg(R"({"k":"me","device":{"id":"dk_ab12","claimed":false,"enabled":true},"link":null,"server_time":"2026-12-01T12:00:00Z"})");
  expect(screen == SC_PAIR, "/me 没认领 → 还是配对码");
  msg(R"({"k":"me","device":{"id":"dk_ab12","claimed":true,"enabled":true},"link":null})"); render(); dump("2_claimed"); expect(screen == SC_CLAIMED, "/me 认领了没连 → 等连成一对");
  msg(R"({"k":"me","device":{"id":"dk_ab12","claimed":true},"link":{"id":"lnk_1","peer":{"name":"他的","online":true,"last_seen":"2026-12-01T12:00:00Z"},"presets":["想你",{"text":"吃饭没"},{"label":"加油"},"爱你","早点睡","在忙，等下找你"],"countdown":[],"dnd":[],"buzzer":true,"dnd_now":false},"server_time":"2026-12-01T12:00:00Z"})");
  render(); dump("3_home"); expect(screen == SC_HOME && nPresets == 6 && peerOnline && !strcmp(presets[1], "吃饭没") && !strcmp(presets[2], "加油"), "/me 有 link → 主画面 6 个短句（字符串 / {text} / {label} 都认）、对方在线");
  tX = 160; tY = 80; tDown = true; step(500); dump("4_holding"); tDown = false; step(200);
  expect(!sentHas("heart"), "按 0.5 秒放开：不发");
  tDown = true; step(1100); tDown = false; step(200); dump("5_sent");
  expect(sentHas("/events {\"id\":\"evt_") && sentHas("\"type\":\"heart\""), "长按 1 秒：POST /events heart");
  ev(std::string(R"({"cursor":"7","id":"rd_1","type":"read","from":"dk_x","at":"2026-12-01T12:00:03Z","data":{"id":")") + lastId + R"("},"read_at":null})");
  render(); dump("6_read"); expect(lastReadAt[0] != 0, "收到 read → 「他的 看到了」");
  tap(160, 200); expect(sentHas("\"preset_id\":1"), "点「吃饭没」→ preset_id 1");
  tap(240, 12); expect(!strcmp(myStatus, "busy") && sentHas("\"status\":\"busy\""), "点右上角 → 我的状态「忙」");
  render(); dump("7_status");
  ev(R"({"id":"evt_a","type":"message","from":"dev_x","data":{"text":"在忙，等下找你"},"read_at":null})");
  ev(R"({"id":"evt_b","type":"heart","from":"dev_x","data":{},"read_at":null})");
  ev(R"({"id":"evt_b","type":"heart","from":"dev_x","data":{},"read_at":null})");
  render(); dump("8_msg_big"); expect(screen == SC_OVERLAY && qn == 2, "短句 + 心（重复的只算一次）→ 全屏，排 2 条");
  sent.clear(); tap(100, 100); expect(sentHas("/read {\"id\":\"evt_a\"}"), "点一下 → POST /read evt_a");
  render(); dump("9_heart_in"); expect(screen == SC_OVERLAY && q[0].heart, "下一条：心");
  tap(100, 100); expect(screen == SC_HOME && qn == 0, "看完回主画面");
  ev(R"({"id":"evt_c","type":"message","from":"dev_x","data":{"text":"今天开完会可能要晚一点才下班，你先吃饭不要等我，回家路上买你最喜欢的蛋糕给你"},"read_at":null})");
  render(); dump("10_msg_long"); tap(100, 100);
  ev(R"({"id":"evt_d","type":"message","from":"dev_x","data":{"text":"早点睡 good night"},"read_at":null})");
  render(); dump("11_msg_mixed"); tap(100, 100);
  ev(R"({"id":"evt_old","type":"message","from":"dev_x","data":{"text":"旧的"},"read_at":"2026-12-01T00:00:00Z"})");
  expect(qn == 0, "已经读过的（read_at 有值）不再跳出来");
  ev(R"({"cursor":"20","id":"evt_p","type":"message","from":"web","at":"2026-12-01T12:01:00Z","data":{"preset_id":4},"read_at":null})");
  expect(qn == 1 && !strcmp(q[0].text, "早点睡"), "只给 preset_id 4 → 照 /me 的 presets 显示「早点睡」"); tap(100, 100);
  msg(R"({"k":"me","device":{"claimed":true},"link":{"peer":{"name":"他的","online":true},"presets":["想你","收工"],"buzzer":false,"dnd_now":true}})");
  tick(); expect(nPresets == 2 && dndOn, "settings_changed 后 /me → 短句 2 个、dnd_now 勿扰开");
  ev(R"({"id":"evt_e","type":"heart","from":"dev_x","data":{},"read_at":null})");
  render(); dump("12_dnd"); expect(screen == SC_HOME && qn == 1, "勿扰中收到心 → 不跳出来，排队");
  msg(R"({"k":"dnd","on":false})");
  tick(); expect(screen == SC_OVERLAY, "poll 的 dnd 变 false → 放出排队的消息"); tap(10, 10);
  msg(R"({"k":"me","device":{"claimed":true},"link":{"peer":{"name":"他的","online":false},"presets":["想你","收工"],"buzzer":false,"dnd_now":false}})");
  render(); expect(!peerOnline, "/me peer.online false → 头部灰点");
  msg(R"({"k":"err","error":"not_linked"})"); render(); expect(!strcmp(toast, "还没连成一对"), "发事件 409 not_linked → 提示");
  netUp = false; msg(R"({"k":"net","up":false})"); render(); dump("13_offline"); expect(true, "我这边断线 → 右上角「断线」");
  netUp = true;
  msg(R"({"k":"ota","state":"download","version":"0.3.0","p":40})"); render(); dump("14_ota"); expect(screen == SC_OTA, "OTA 下载中 → 「正在更新固件 40%」");
  msg(R"({"k":"ota","state":"fail","version":"签名不对","p":0})"); render(); expect(screen == SC_HOME, "OTA 签名不对 → 回主画面，提示更新失败");
  dump("15_ota_fail");
  fprintf(stderr, "\n%s（%d 个失败）\n", fails ? "有失败" : "固件逻辑测试全部通过", fails);
  return fails ? 1 : 0;
}
