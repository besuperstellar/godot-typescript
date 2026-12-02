#pragma once

#include <cstdint>
#include <vector>

#include <gdextension_interface.h>
#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/string.hpp>
#include <godot_cpp/variant/string_name.hpp>
#include <godot_cpp/variant/variant.hpp>

#include "bindings.h"

namespace godot {
class TypeScript;
struct ScriptMethod;
}

// What the shared part asks of the JavaScript engine: defined once per build, by src/v8/ natively or src/page/ on the
// web, chosen by which sources CMake compiles, so no call is indirect. Main thread only: the shared part checks the
// thread before each call and answers from the declarations off it. Each operation that runs JavaScript reports a
// JavaScript exception itself (push_error, and the debuggers natively) and returns failure.
namespace jsb::script_engine {

// A script's slot in the engine (natively its module, class and per-method functions), held in TypeScript::class_ref;
// -1: none.
using ClassRef = int32_t;

enum class CallResult { OK, NO_METHOD, THREW };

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
void finish();
void shut_down();

// Scripts. load_class: natively compile and evaluate the script's module (stripping a .ts); on the page, find the
// module among those already imported. On success script.class_ref holds the class and base_type its engine base.
// declaration_entry: the JSON text of the layer's $declaration_entry(class), decoded by declarations_from_entry.
// set_methods: the declared methods, in the order call() indexes them. module_sources: the files the class's module
// graph reads, hashed, for the declarations file (empty where the engine can't tell). release_class: main thread.
bool load_class(godot::TypeScript& script, godot::StringName& base_type, godot::String& error);
bool declaration_entry(ClassRef script_class, const godot::String& path, godot::String& json, godot::String& error);
bool set_methods(ClassRef script_class, const std::vector<godot::ScriptMethod>& methods, godot::String& error);
godot::Dictionary module_sources(ClassRef script_class, const godot::String& path);
void release_class(ClassRef script_class);

// Bindings: each engine allocates its own subclass of Binding.
Binding* new_binding(GDExtensionObjectPtr owner);
void delete_binding(Binding* binding);

// Instances, keyed on the owner's Binding: the instance's JS object is the owner's wrapper. instantiate constructs the
// class around the owner (defaults, field initialisers, constructor) and makes the result its wrapper. `method` is the
// index in set_methods' list; call leaves `result` as it is when the method returns undefined. get and set reach an
// own property or an accessor of the class, or a declared property (`declared`), and return false otherwise.
// resolve_onready sets one onready field through the layer's resolveOnready.
bool instantiate(Binding& self, ClassRef script_class);
CallResult call(Binding& self, ClassRef script_class, int32_t method, const GDExtensionConstVariantPtr* arguments,
		int32_t count, GDExtensionVariantPtr result);
bool get(Binding& self, ClassRef script_class, const godot::StringName& name, bool declared, godot::Variant& value);
bool set(Binding& self, ClassRef script_class, const godot::StringName& name, bool declared, const godot::Variant& value);
bool resolve_onready(Binding& self, ClassRef script_class, const godot::StringName& name);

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
