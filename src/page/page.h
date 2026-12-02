#pragma once

#include <cstdint>
#include <vector>

#include <gdextension_interface.h>
#include <godot_cpp/variant/string.hpp>
#include <godot_cpp/variant/string_name.hpp>
#include <godot_cpp/variant/variant.hpp>

#include "bindings.h"

// The page engine's C++ half, shared by src/page/*.cpp: the areas both sides read in place, the handle table, the
// Variant codec and the names. src/page/js/page.js is the other half.
namespace jsb::page {

// The shared Binding with the page's handle: a slot of the handle table.
struct PageBinding : Binding {
	int32_t handle = 0;
};

inline PageBinding* page_binding(Binding* binding) {
	return static_cast<PageBinding*>(binding);
}

// ---- The areas (areas.cpp). page.js reads their addresses and capacities from the table, again after every call
// that may have grown them: [values address, capacity in doubles, bytes address, capacity in bytes, side results…].
constexpr int AREA_VALUES = 0;
constexpr int AREA_VALUE_CAPACITY = 1;
constexpr int AREA_BYTES = 2;
constexpr int AREA_BYTE_CAPACITY = 3;
constexpr int AREA_SIDE = 4;
constexpr int AREA_TABLE_SIZE = 8;

int32_t* area_table();
double* values_area();
uint8_t* byte_area();
int32_t* side_results(); // [0] a new wrapper's class index, or a count; [1] its strength
void grow_values(int32_t doubles);
void grow_bytes(int32_t bytes);
// UTF-32 at the byte area's start: its length in code points.
int32_t put_text_at_start(const godot::String& text);
godot::String text_at(int32_t offset, int32_t count);

// ---- The handle table (handles.cpp). A slot outlives its object until every wrapper of it is collected, so a stale
// wrapper can never reach another object that reused the slot.
struct PageSlot {
	GDExtensionObjectPtr owner = nullptr; // null once the engine freed the object (forget_wrapper)
	PageBinding* binding = nullptr;       // null once the binding is deleted
	int32_t live_wrappers = 0;            // wrappers made for this slot and not yet collected
	int32_t class_index = -1;
	bool strong = false;
};

void start_classes();
PageSlot* slot_at(int32_t handle); // null for a handle out of range
int32_t class_index_of(GDExtensionObjectPtr owner);
// An object result: 0 for null; h when the page has a wrapper; -h when it must make one (its class index and
// strength in the side results). `owns_reference`: the caller holds a reference the wrapper may take.
int32_t object_result(GDExtensionObjectPtr owner, bool owns_reference);
// Takes the collected wrappers' handles from the page: each releases the reference its wrapper held.
void take_collected();
void release_all_slots();

// ---- Names (values.cpp): a StringName crosses as an id, interned once.
int32_t intern(const godot::StringName& name);
int32_t intern_text(const godot::String& text);
const godot::StringName& name_of(int32_t id);
const godot::Variant& name_variant_of(int32_t id);

// ---- Variants (values.cpp): [tag, payload…] doubles in the values area, strings and packed arrays in the byte area.
struct Writer {
	int32_t at = 0;
	int32_t byte_at = 0;
	void put(double value);
	void put_text(int32_t tag, const godot::String& value);
	void write(const godot::Variant& value);
};

struct Reader {
	int32_t at = 0;
	double take();
	godot::Variant read();
};

// Callables: a JavaScript function the engine holds, by the page's function id; a Godot Callable the page holds, by
// this side's id.
godot::Callable page_function(int32_t id);
int64_t page_function_count();
int32_t hold_callable(const godot::Callable& callable);
bool held_callable(int32_t id, godot::Callable& callable);
void release_held_callable(int32_t id);
void release_all_held_callables();

// ---- Errors thrown from an export (exports.cpp): set the message, return, and let the export throw it once every
// C++ object with a destructor is gone.
enum ThrownKind : int32_t { THROWN_NONE = 0, THROWN_FREED = 1, THROWN_WRONG_CLASS = 2, THROWN_NOT_OBJECT = 3, THROWN_MESSAGE = 4 };
void throw_now(int32_t kind);
GDExtensionObjectPtr receiver_or_throw(int32_t handle);

// The typed exports, by call shape (generated page/exports.gen.cpp): function-table entries, 0 for a shape
// without one.
std::vector<int32_t> typed_exports();

// The script classes the page loaded, by ClassRef (script_engine_page.cpp).
godot::Object* script_of_class(int32_t script_class);
extern GDExtensionObjectPtr constructing_owner;

}

// The page's functions, as EM_JS imports (script_engine_page.cpp).
extern "C" {
void typescript_page_set_wrapper_strength(int32_t handle, int32_t strong);
void typescript_page_adopt_constructing(int32_t handle, int32_t strong);
void typescript_page_learn_name(int32_t id, int32_t length);
int32_t typescript_page_invoke(int32_t function, int32_t count);
void typescript_page_release_function(int32_t function);
int32_t typescript_page_take_collected();
void typescript_page_throw_error(int32_t kind, int32_t detail_length);
}
