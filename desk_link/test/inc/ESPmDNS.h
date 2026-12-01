#pragma once
#include <WiFi.h>
struct MDNSC { IPAddress queryHost(const std::string&, int) { return IPAddress(); } void begin(const char*) {} }; extern MDNSC MDNS;
