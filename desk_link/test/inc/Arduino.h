#pragma once
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <stdarg.h>
#include <string>
#include <algorithm>
#define PROGMEM
#define pgm_read_byte(a) (*(const uint8_t*)(a))
#define pgm_read_word(a) (*(const uint16_t*)(a))
#define pgm_read_dword(a) (*(const uint32_t*)(a))
#define pgm_read_pointer(a) (*(void* const*)(a))
#define CONFIG_IDF_TARGET "esp32"
#define OUTPUT 1
class __FlashStringHelper;
typedef bool boolean; typedef uint8_t byte;
typedef std::string String;
using std::min; using std::max;
template<class T, class L, class H> T constrain(T x, L l, H h) { return x < l ? l : x > h ? h : x; }
inline long map(long x, long a, long b, long c, long d) { return (x - a) * (d - c) / (b - a) + c; }
uint32_t millis(); void delay(uint32_t); uint32_t esp_random();
inline void pinMode(int, int) {} inline void tone(int, int, int) {}
class Print {
 public:
  virtual size_t write(uint8_t) = 0;
  virtual size_t write(const uint8_t* b, size_t n) { for (size_t i = 0; i < n; i++) write(b[i]); return n; }
  size_t print(const char* s) { return write((const uint8_t*)s, strlen(s)); }
  size_t print(const std::string& s) { return print(s.c_str()); }
  size_t print(int v) { char b[16]; snprintf(b, 16, "%d", v); return print(b); }
  size_t println(const char* s = "") { print(s); return print("\n"); }
  size_t printf(const char* f, ...) { char b[512]; va_list a; va_start(a, f); vsnprintf(b, sizeof b, f, a); va_end(a); return print(b); }
  virtual ~Print() {}
};
struct SerialC : public Print { size_t write(uint8_t c) override { fputc(c, stderr); return 1; } void begin(int) {} int available() { return 0; } int read() { return -1; } void flush() {} };
extern SerialC Serial;
struct EspC { void restart() { exit(0); } }; extern EspC ESP;
inline void configTzTime(const char*, const char*, const char*) {}
#define radians(d) ((d)*M_PI/180.0)
