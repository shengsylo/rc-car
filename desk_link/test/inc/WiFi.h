#pragma once
#include <Arduino.h>
#define WL_CONNECTED 3
#define WIFI_STA 1
struct IPAddress { uint8_t a[4]; IPAddress(int p=0,int q=0,int r=0,int s=0){a[0]=p;a[1]=q;a[2]=r;a[3]=s;} bool operator!=(const IPAddress&o) const {return memcmp(a,o.a,4)!=0;} std::string toString() const { char b[20]; snprintf(b,20,"%d.%d.%d.%d",a[0],a[1],a[2],a[3]); return b; } };
struct WiFiC { int st = WL_CONNECTED; int status() { return st; } std::string macAddress() { return "AA:BB:CC:DD:EE:FF"; } IPAddress localIP() { return IPAddress(192,168,1,50); } int RSSI() { return -50; } void mode(int) {} void setSleep(bool) {} void begin(const char*, const char*) {} };
extern WiFiC WiFi;
