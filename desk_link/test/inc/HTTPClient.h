#pragma once
#include <Arduino.h>
struct HTTPClient { void setTimeout(int) {} bool begin(const std::string& u) { fprintf(stderr, "[http] %s\n", u.c_str()); return true; } void addHeader(const char*, const std::string&) {} int POST(const std::string&) { return -1; } int GET() { return -1; } std::string getString() { return ""; } void end() {} };
