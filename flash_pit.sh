#!/usr/bin/env bash
# 赛道屏（维修站屏幕）烧录 —— 命令行版，跟 RC Studio「设备」→ 型号选「赛道屏」→ 一键装 是同一套
#
#   ESP32-C3 SuperMini： bash flash_pit.sh
#   普通 ESP32 DevKit：  BOARD=esp32 bash flash_pit.sh
#   只重新写 WiFi：      bash flash_pit.sh --prov
#   只看串口（触摸校准）：bash flash_pit.sh --monitor
#
# 固件 0.2 起 WiFi 不再编进固件：刷完经 USB 写进 NVS（跟车一样）。
set -uo pipefail
cd "$(dirname "$0")"
BOARD="${BOARD:-c3}"
die(){ printf "\n\033[1;31m✗ %s\033[0m\n" "$*"; exit 1; }
command -v arduino-cli >/dev/null || die "先跑一次 bash flash.sh 装好工具"
command -v node >/dev/null || die "先跑一次 bash flash.sh"
[[ -d node_modules/serialport ]] || npm install --no-audit --no-fund --silent
case "${1:-}" in
  --monitor) P="$(ls /dev/cu.usbmodem* /dev/cu.usbserial* /dev/cu.wchusbserial* /dev/cu.SLAB_USBtoUART* 2>/dev/null | head -1)"
             [[ -n "$P" ]] || die "没找到 USB 串口"
             echo "点屏幕四个角，记下 raw 值填进 pit_display.ino 的 TS_MINX/MAXX/MINY/MAXY（Ctrl+C 退出）"
             exec arduino-cli monitor -p "$P" -c baudrate=115200 ;;
  --prov)    exec node tools/rc.js prov ;;
  *)         exec node tools/rc.js setup "pit-$BOARD" ;;
esac
