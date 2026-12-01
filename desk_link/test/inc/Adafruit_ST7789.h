#pragma once
#include <Adafruit_GFX.h>
#include <SPI.h>
struct Adafruit_ST7789 : public Adafruit_GFX {
  uint16_t fb[240][320];
  Adafruit_ST7789(SPIClass*, int, int, int) : Adafruit_GFX(320, 240) {}
  void init(int, int) {} void invertDisplay(bool) {} void setRotation(uint8_t) override { _width = 320; _height = 240; }
  void drawPixel(int16_t x, int16_t y, uint16_t c) override { if (x >= 0 && y >= 0 && x < 320 && y < 240) fb[y][x] = c; }
};
