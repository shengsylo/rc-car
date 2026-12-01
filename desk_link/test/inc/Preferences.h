#pragma once
#include <Arduino.h>
#include <map>
struct Preferences { std::map<std::string,std::string> m; bool begin(const char*, bool) { return true; }
  size_t getString(const char* k, char* o, size_t n) { std::string v = m.count(k) ? m[k] : ""; strncpy(o, v.c_str(), n-1); o[n-1]=0; return v.size(); }
  void putString(const char* k, const char* v) { m[k] = v; } uint32_t getUInt(const char* k, uint32_t d) { return m.count(k) ? atoi(m[k].c_str()) : d; }
  void putUInt(const char* k, uint32_t v) { m[k] = std::to_string(v); } void clear() { m.clear(); } };
