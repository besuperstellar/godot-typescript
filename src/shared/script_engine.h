#pragma once

#include <cstdint>
#include <vector>

#include <gdextension_interface.h>
#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/string.hpp>

#include "bindings.h"

// What the shared part asks of the JavaScript engine: defined once per build, by src/v8/ natively or src/page/ on the
// web, chosen by which sources CMake compiles, so no call is indirect. Main thread only: the shared part checks the
// thread before each call and answers from the declarations off it. Each operation that runs JavaScript reports a
// JavaScript exception itself (push_error, and the debuggers natively) and returns failure.
namespace jsb::script_engine {

// Lifetime. start() runs when JavaScript is first used (lazily, from the first compile) and returns false once the
// engine has shut down. frame() runs once per Godot frame, before the shared release queue drains: natively V8's
// platform tasks and the promise checkpoint; on the page, the collected wrappers' handles. finish() is the last
// checkpoint, at quit.
bool start();
// True from the engine's start until its shut-down; each engine keeps it (an inline read: every call from the engine
// into a script asks).
inline bool running = false;
inline bool started() {
	return running;
}
void frame();
void shut_down();

// Bindings: each engine allocates its own subclass of Binding.
Binding* new_binding(GDExtensionObjectPtr owner);
void delete_binding(Binding* binding);

// The shared Bindings' changes: keep the wrapper alive or let the collector have it; the object is gone, so calls
// through any wrapper of it must throw.
void set_wrapper_strength(Binding& binding, bool strong);
void forget_wrapper(Binding& binding);

// TypeScript.runtime_statistics and collect_garbage: the shared part writes "release"; each engine adds "engine",
// "function_callables", and "heap" and "collections" where it has them. collect_garbage collects fully, the collected
// wrappers queued, and returns false where the engine can't force a collection.
void add_engine_statistics(godot::Dictionary& statistics, bool drain);
bool collect_garbage();

}
