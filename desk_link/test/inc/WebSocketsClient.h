#pragma once
#include <Arduino.h>
#include <vector>
enum WStype_t { WStype_ERROR, WStype_DISCONNECTED, WStype_CONNECTED, WStype_TEXT };
struct WebSocketsClient { typedef void (*CB)(WStype_t, uint8_t*, size_t); CB cb = nullptr; std::vector<std::string> sent;
  void begin(const char*, uint16_t, const char*) {} void beginSSL(const char*, uint16_t, const char*) {} void setExtraHeaders(const char*) {} void onEvent(CB c) { cb = c; }
  void setReconnectInterval(uint32_t) {} void enableHeartbeat(int,int,int) {} void disconnect() {} void loop() {}
  bool sendTXT(const std::string& s) { sent.push_back(s); return true; } };
