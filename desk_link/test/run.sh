#!/usr/bin/env bash
# 不用硬件测试小屏固件：把 desk_link.ino 真实的画面/逻辑代码在电脑上编译，网络换成假的，喂 LotionHub 消息、模拟触摸。
# 用法：bash desk_link/test/run.sh   （要 c++、python3；Arduino 库在 ~/Arduino/libraries，或设 ARDUINO_LIBS）
# 画面截图：desk_link/test/out/*.ppm（预览：open out/3_home.ppm 或用 python PIL 转 png）
set -euo pipefail
cd "$(dirname "$0")"
L="${ARDUINO_LIBS:-$HOME/Arduino/libraries}"; [ -d "$L" ] || L="$HOME/Documents/Arduino/libraries"   # Mac 的 arduino-cli 默认在 Documents 下
G=$(ls -d "$L"/Adafruit*GFX* | head -1); GS="$G"; [ -f "$G/src/Adafruit_GFX.cpp" ] && GS="$G/src"
U="$L/U8g2_for_Adafruit_GFX/src"; J="$L/ArduinoJson/src"
mkdir -p build out
python3 strip.py ../desk_link.ino build/stripped.ino      # 去掉 #ifndef DESK_HOST 的网络/OTA 部分
python3 mkcpp.py build/stripped.ino build/gen x >/dev/null # 自己生成函数原型
cat build/gen/main.cpp harness.inc > build/desk_host.cpp
[ -f build/fonts.o ] || ${CC:-cc} -c -O1 -w -DU8G2_USE_LARGE_FONTS -I "$U" -o build/fonts.o "$U/u8g2_fonts.c"
${CXX:-c++} -std=c++17 -O1 -w -DDESK_HOST -DARDUINO=10800 \
  -DARDUINOJSON_ENABLE_ARDUINO_STRING=0 -DARDUINOJSON_ENABLE_ARDUINO_STREAM=0 -DARDUINOJSON_ENABLE_ARDUINO_PRINT=0 -DARDUINOJSON_ENABLE_PROGMEM=0 \
  -I inc -I "$GS" -I "$U" -I "$J" -o build/desk_host build/desk_host.cpp "$GS/Adafruit_GFX.cpp" "$U/U8g2_for_Adafruit_GFX.cpp" build/fonts.o
OUT="$PWD/out" TZ=Asia/Kuala_Lumpur ./build/desk_host
