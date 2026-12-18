#pragma once

#include <v8.h>

// V8 UTF-8 callbacks shared by amaro's glue (type_stripper.cpp) and native worker globals (worker_runtime.cpp), where
// browser TextEncoder/TextDecoder globals are absent. Safe on any isolate.
namespace jsb {

// Decodes an ArrayBuffer or ArrayBufferView as UTF-8 (replacing invalid sequences with U+FFFD), or "" for other inputs.
void utf8_decode(const v8::FunctionCallbackInfo<v8::Value>& info);
// Encodes `info[0]` as UTF-8 into a new Uint8Array, replacing unpaired UTF-16 code units with U+FFFD.
void utf8_encode(const v8::FunctionCallbackInfo<v8::Value>& info);
// Writes whole UTF-8 code points from `info[0]` into `info[1]` (an ArrayBufferView), returning { read, written } with
// `read` in UTF-16 code units.
void utf8_encode_into(const v8::FunctionCallbackInfo<v8::Value>& info);

}
