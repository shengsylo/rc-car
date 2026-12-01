#pragma once
#include <SPI.h>
struct TS_Point { int16_t x, y, z; };
struct XPT2046_Touchscreen { XPT2046_Touchscreen(int, int) {} bool begin(SPIClass&) { return true; } void setRotation(int) {} bool touched(); TS_Point getPoint(); };
