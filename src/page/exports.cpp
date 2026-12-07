// The side module's exports the page calls (page.js X), each reached through its function-table entry: install hands
// the page their table indexes (exported_functions). Every argument and result is a number; values cross in the
// areas. An export that must throw checks its receiver and object arguments first, while no C++ object with a
// destructor exists on its frame, or runs its work in a function that returns and then throws.
#include <array>
#include <vector>

#include <godot_cpp/classes/object.hpp>
#include <godot_cpp/classes/ref.hpp>
#include <godot_cpp/classes/resource_loader.hpp>
#include <godot_cpp/classes/script.hpp>
#include <godot_cpp/godot.hpp>
#include <godot_cpp/variant/callable.hpp>

#include "declarations.h"
#include "language.h"
#include "page.h"
#include "page_classes.h"
#include "placeholders.h"

using godot::String;
using godot::StringName;
using godot::Variant;

namespace jsb::page {

GDExtensionObjectPtr constructing_owner = nullptr;

namespace {

// RefCounted.init_ref, Object.notification and Object.set_script, by their hashes in extension_api.json.
constexpr int64_t INIT_REF_HASH = 2240911060;
constexpr int64_t NOTIFICATION_HASH = 4023243586;
constexpr int64_t SET_SCRIPT_HASH = 1114965689;

// A pointer: a godot::String made during static initialisation would call into the engine before it is there.
String* thrown_message = nullptr;
int32_t thrown_kind = THROWN_NONE;

GDExtensionMethodBindPtr bind_of(const char* class_name, const char* method, int64_t hash) {
	StringName class_name_name(class_name);
	StringName method_name(method);
	return godot::gdextension_interface::classdb_get_method_bind(class_name_name._native_ptr(), method_name._native_ptr(), hash);
}

void fail(const String& message) {
	thrown_kind = THROWN_MESSAGE;
	if (thrown_message == nullptr) thrown_message = new String();
	*thrown_message = message;
}

// The engine's call error, in the words natively thrown (src/v8/conversions.cpp call_error), and GDScript's for a
// method missing from an object.
void fail_call(const GDExtensionCallError& error, GDExtensionObjectPtr self, const Variant* first) {
	if (error.error == GDEXTENSION_CALL_ERROR_INVALID_METHOD && self != nullptr && first != nullptr && (first->get_type() == Variant::STRING || first->get_type() == Variant::STRING_NAME)) {
		godot::Object* object = godot::internal::get_object_instance_binding(self);
		String base = object->get_class();
		godot::Ref<godot::Script> script = object->get_script();
		if (script.is_valid()) {
			String script_name = String(script->get_global_name());
			if (script_name.is_empty()) script_name = script->get_path().get_file();
			if (!script_name.is_empty()) base += " (" + script_name + ")";
		}
		return fail("Invalid call. Nonexistent function '" + String(*first) + "' in base '" + base + "'.");
	}
	switch (error.error) {
		case GDEXTENSION_CALL_ERROR_INVALID_METHOD: return fail("no such method");
		case GDEXTENSION_CALL_ERROR_INVALID_ARGUMENT: return fail("an argument has the wrong type");
		case GDEXTENSION_CALL_ERROR_TOO_MANY_ARGUMENTS: return fail("too many arguments");
		case GDEXTENSION_CALL_ERROR_TOO_FEW_ARGUMENTS: return fail("too few arguments");
		default: return fail("the call failed");
	}
}

// Throws what fail() set, if anything: called with no C++ object alive on the export's frame.
void throw_pending() {
	if (thrown_kind == THROWN_NONE) return;
	int32_t kind = thrown_kind;
	thrown_kind = THROWN_NONE;
	int32_t length = put_text_at_start(*thrown_message);
	*thrown_message = String();
	typescript_page_throw_error(kind, length);
}

struct ReadArguments {
	std::vector<Variant> values;
	std::vector<GDExtensionConstVariantPtr> pointers;
	explicit ReadArguments(int32_t count, int32_t first = 0) {
		Reader reader;
		reader.at = first;
		values.reserve(static_cast<size_t>(count));
		for (int32_t at = 0; at < count; ++at) values.push_back(reader.read());
		for (Variant& value : values) pointers.push_back(value._native_ptr());
	}
};

void call_bind_work(GDExtensionMethodBindPtr bind, GDExtensionObjectPtr self, int32_t count) {
	ReadArguments arguments(count);
	Variant result;
	GDExtensionCallError error = {GDEXTENSION_CALL_OK, 0, 0};
	godot::gdextension_interface::object_method_bind_call(bind, self, arguments.pointers.data(), count, result._native_ptr(), &error);
	if (error.error != GDEXTENSION_CALL_OK) return fail_call(error, self, count > 0 ? &arguments.values[0] : nullptr);
	Writer writer;
	writer.write(result);
}

// A utility function through its typed pointer call: each argument converted from its Variant to the type the
// function takes, the result back into a Variant.
void call_utility_work(int32_t position, int32_t count) {
	const PageUtility& utility = utilities[position];
	static std::vector<GDExtensionPtrUtilityFunction>* functions = nullptr;
	if (functions == nullptr) functions = new std::vector<GDExtensionPtrUtilityFunction>(static_cast<size_t>(utility_count), nullptr);
	// Read before any failure: each function the page wrote counted a use, which only its Callable gives back.
	ReadArguments arguments(count);
	GDExtensionPtrUtilityFunction& function = (*functions)[static_cast<size_t>(position)];
	if (function == nullptr) {
		StringName name(utility.name);
		function = godot::gdextension_interface::variant_get_ptr_utility_function(name._native_ptr(), utility.hash);
		if (function == nullptr) return fail(String(utility.name) + " is not in this build of Godot");
	}
	constexpr size_t STORAGE = 64; // the largest typed value, a Projection
	std::vector<std::array<uint64_t, STORAGE / 8>> storage(static_cast<size_t>(count));
	std::vector<GDExtensionConstTypePtr> pointers(static_cast<size_t>(count));
	for (int32_t at = 0; at < count; ++at) {
		int32_t type = utility.vararg || at >= utility.argument_count ? -1 : utility.arguments[at];
		if (type < 0) {
			pointers[static_cast<size_t>(at)] = arguments.values[static_cast<size_t>(at)]._native_ptr();
			continue;
		}
		godot::gdextension_interface::get_variant_to_type_constructor(static_cast<GDExtensionVariantType>(type))(storage[static_cast<size_t>(at)].data(), arguments.values[static_cast<size_t>(at)]._native_ptr());
		pointers[static_cast<size_t>(at)] = storage[static_cast<size_t>(at)].data();
	}
	Variant result;
	std::array<uint64_t, STORAGE / 8> returned = {};
	if (utility.returned == -1) {
		function(result._native_ptr(), pointers.data(), count);
	} else if (utility.returned >= 0) {
		function(returned.data(), pointers.data(), count);
		godot::gdextension_interface::get_variant_from_type_constructor(static_cast<GDExtensionVariantType>(utility.returned))(result._native_ptr(), returned.data());
		GDExtensionPtrDestructor destroy = godot::gdextension_interface::variant_get_ptr_destructor(static_cast<GDExtensionVariantType>(utility.returned));
		if (destroy != nullptr) destroy(returned.data());
	} else {
		function(nullptr, pointers.data(), count);
	}
	for (int32_t at = 0; at < count; ++at) {
		int32_t type = utility.vararg || at >= utility.argument_count ? -1 : utility.arguments[at];
		if (type < 0) continue;
		GDExtensionPtrDestructor destroy = godot::gdextension_interface::variant_get_ptr_destructor(static_cast<GDExtensionVariantType>(type));
		if (destroy != nullptr) destroy(storage[static_cast<size_t>(at)].data());
	}
	Writer writer;
	writer.write(result);
}

void value_call_work(bool is_static, int32_t type, int32_t method, int32_t count) {
	Reader reader;
	Variant self = is_static ? Variant() : reader.read();
	ReadArguments arguments(count, reader.at);
	std::vector<const Variant*> pointers;
	for (const Variant& value : arguments.values) pointers.push_back(&value);
	Variant result;
	GDExtensionCallError error = {GDEXTENSION_CALL_OK, 0, 0};
	if (is_static)
		Variant::callp_static(static_cast<Variant::Type>(type), name_of(method), pointers.data(), count, result, error);
	else
		self.callp(name_of(method), pointers.data(), count, result, error);
	if (error.error != GDEXTENSION_CALL_OK) return fail_call(error, nullptr, nullptr);
	Writer writer;
	writer.write(result);
}

void call_held_work(int32_t id, int32_t count) {
	ReadArguments arguments(count); // before the failure, as in call_utility_work
	godot::Callable callable;
	if (!held_callable(id, callable)) return fail("the Callable behind this function was released");
	godot::Array array;
	for (const Variant& value : arguments.values) array.push_back(value);
	Variant result = callable.callv(array);
	Writer writer;
	writer.write(result);
}

int32_t construct_work(int32_t class_index, int32_t script_class) {
	const PageClass& entry = classes[class_index];
	StringName name(entry.name);
	GDExtensionObjectPtr owner = godot::gdextension_interface::classdb_construct_object2(name._native_ptr());
	if (owner == nullptr) {
		fail(String(entry.name) + " could not be constructed");
		return 0;
	}
	static GDExtensionMethodBindPtr notification = bind_of("Object", "notification", NOTIFICATION_HASH);
	int64_t postinitialize = godot::Object::NOTIFICATION_POSTINITIALIZE;
	GDExtensionBool reversed = 0;
	const GDExtensionConstTypePtr notification_arguments[2] = {&postinitialize, &reversed};
	godot::gdextension_interface::object_method_bind_ptrcall(notification, owner, notification_arguments, nullptr);
	if (entry.ref_counted) {
		static GDExtensionMethodBindPtr init_ref = bind_of("RefCounted", "init_ref", INIT_REF_HASH);
		GDExtensionBool initialized = 0;
		godot::gdextension_interface::object_method_bind_ptrcall(init_ref, owner, nullptr, &initialized);
	}
	PageBinding* binding = page_binding(binding_of(owner));
	PageSlot* slot = slot_at(binding->handle);
	slot->live_wrappers += 1;
	slot->strong = true;
	typescript_page_adopt_constructing(binding->handle, 1);
	binding->scripted = script_class >= 0;
	adopt_wrapper(binding, false, entry.ref_counted);
	if (script_class >= 0) {
		godot::Object* script = script_of_class(script_class);
		if (script == nullptr) {
			fail("a class extending a Godot class must be loaded as a script resource");
			return binding->handle;
		}
		static GDExtensionMethodBindPtr set_script = bind_of("Object", "set_script", SET_SCRIPT_HASH);
		Variant script_variant(script);
		const GDExtensionConstTypePtr arguments[1] = {script_variant._native_ptr()};
		GDExtensionObjectPtr outer = constructing_owner;
		constructing_owner = owner;
		godot::gdextension_interface::object_method_bind_ptrcall(set_script, owner, arguments, nullptr);
		constructing_owner = outer;
	}
	return binding->handle;
}

// The mounted pack's modules (merge_pack_declarations, src/shared/declarations.h), or why it doesn't fit, thrown.
void add_pack_modules_work(int32_t length) {
	String error;
	godot::PackedStringArray modules = godot::merge_pack_declarations(text_at(0, length), error);
	if (!error.is_empty()) return fail(error);
	Writer writer;
	writer.write(modules);
}

// ---- The exports.

int32_t export_intern(int32_t length) {
	return intern_text(text_at(0, length));
}

int32_t export_construct(int32_t class_index, int32_t script_class) {
	if (class_index < 0 || class_index >= class_count) return 0;
	int32_t handle = construct_work(class_index, script_class);
	throw_pending();
	return handle;
}

int32_t export_method_bind(int32_t class_index, int32_t method, double hash) {
	if (class_index < 0 || class_index >= class_count) return 0;
	StringName class_name(classes[class_index].name);
	return static_cast<int32_t>(reinterpret_cast<intptr_t>(godot::gdextension_interface::classdb_get_method_bind(class_name._native_ptr(), name_of(method)._native_ptr(), static_cast<int64_t>(hash))));
}

void export_call_bind(int32_t bind, int32_t receiver, int32_t count, int32_t) {
	GDExtensionObjectPtr self = nullptr;
	if (receiver != 0) {
		self = receiver_or_throw(receiver);
		if (self == nullptr) return;
	}
	call_bind_work(reinterpret_cast<GDExtensionMethodBindPtr>(static_cast<intptr_t>(bind)), self, count);
	throw_pending();
}

void export_call_utility(int32_t position, int32_t count) {
	if (position < 0 || position >= utility_count) return;
	call_utility_work(position, count);
	throw_pending();
}

void export_value_method(int32_t method, int32_t count) {
	value_call_work(false, 0, method, count);
	throw_pending();
}

void export_value_static(int32_t type, int32_t method, int32_t count) {
	value_call_work(true, type, method, count);
	throw_pending();
}

void export_default_resource(int32_t script_class, int32_t name) {
	godot::TypeScript* script = godot::Object::cast_to<godot::TypeScript>(script_of_class(script_class));
	Writer writer;
	writer.write(script == nullptr ? Variant() : script->default_of(name_of(name)));
}

// A singleton's handle, its wrapper the page's singleton object: -h when the page registers it, h when the object
// has a wrapper already. Singletons stay strong, as natively.
int32_t export_singleton(int32_t name) {
	GDExtensionObjectPtr owner = godot::gdextension_interface::global_get_singleton(name_of(name)._native_ptr());
	if (owner == nullptr) return 0;
	PageBinding* binding = page_binding(binding_of(owner));
	binding->scripted = true; // what keeps a wrapper that is not a RefCounted's strong (update_strength)
	if (binding->wrapped) {
		update_strength(binding);
		return binding->handle;
	}
	PageSlot* slot = slot_at(binding->handle);
	slot->live_wrappers += 1;
	slot->strong = true;
	adopt_wrapper(binding, false, false);
	return -binding->handle;
}

// A wrapper made again for a handle whose wrapper was collected but not yet taken: its class index (its strength in
// the side results), or -1 for an object already freed.
int32_t export_rewrap(int32_t handle) {
	PageSlot* slot = slot_at(handle);
	if (slot == nullptr || slot->owner == nullptr || slot->binding == nullptr) return -1;
	slot->live_wrappers += 1;
	slot->strong = true;
	adopt_wrapper(slot->binding, false, false);
	side_results()[0] = slot->strong ? 1 : 0;
	return slot->class_index;
}

void export_free_object(int32_t handle) {
	GDExtensionObjectPtr owner = receiver_or_throw(handle);
	if (owner == nullptr) return;
	if (is_ref_counted(owner)) {
		fail("a RefCounted object is freed by dropping its references");
		return throw_pending();
	}
	godot::gdextension_interface::object_destroy(owner);
}

// A script whose class JavaScript constructs with `new` before Godot loaded it: loaded as Godot loads a script. Kept
// for the page's life: the class's ClassRef is the page's way to construct it again, and lives only while its script
// does (releasing the script releases the class).
int32_t export_load_script(int32_t length) {
	static std::vector<godot::Ref<godot::Resource>>* loaded = new std::vector<godot::Ref<godot::Resource>>();
	godot::Ref<godot::Resource> resource = godot::ResourceLoader::get_singleton()->load(text_at(0, length));
	godot::TypeScript* script = godot::Object::cast_to<godot::TypeScript>(resource.ptr());
	if (script == nullptr) return -1;
	loaded->push_back(resource);
	script->ensure();
	return script->valid ? script->class_ref : -1;
}

void export_call_held(int32_t id, int32_t count) {
	call_held_work(id, count);
	throw_pending();
}

void export_set_up_reachable(int32_t handle) {
	PageSlot* slot = slot_at(handle);
	if (slot == nullptr || slot->owner == nullptr) return;
	godot::set_up_placeholders_reachable_from(godot::internal::get_object_instance_binding(slot->owner));
}

void export_add_pack_modules(int32_t length) {
	add_pack_modules_work(length);
	throw_pending();
}

void export_grow_values(int32_t doubles) {
	grow_values(doubles);
}

void export_grow_bytes(int32_t bytes) {
	grow_bytes(bytes);
}

}

void throw_now(int32_t kind) {
	typescript_page_throw_error(kind, 0);
}

GDExtensionObjectPtr receiver_or_throw(int32_t handle) {
	PageSlot* slot = slot_at(handle);
	if (slot == nullptr) {
		throw_now(THROWN_NOT_OBJECT);
		return nullptr;
	}
	if (slot->owner == nullptr) throw_now(THROWN_FREED);
	return slot->owner;
}

// In page.js EXPORTS' order.
std::vector<int32_t> exported_functions() {
	return {
		static_cast<int32_t>(reinterpret_cast<intptr_t>(&export_intern)),
		static_cast<int32_t>(reinterpret_cast<intptr_t>(&export_construct)),
		static_cast<int32_t>(reinterpret_cast<intptr_t>(&export_method_bind)),
		static_cast<int32_t>(reinterpret_cast<intptr_t>(&export_call_bind)),
		static_cast<int32_t>(reinterpret_cast<intptr_t>(&export_call_utility)),
		static_cast<int32_t>(reinterpret_cast<intptr_t>(&export_value_method)),
		static_cast<int32_t>(reinterpret_cast<intptr_t>(&export_value_static)),
		static_cast<int32_t>(reinterpret_cast<intptr_t>(&export_default_resource)),
		static_cast<int32_t>(reinterpret_cast<intptr_t>(&export_singleton)),
		static_cast<int32_t>(reinterpret_cast<intptr_t>(&export_rewrap)),
		static_cast<int32_t>(reinterpret_cast<intptr_t>(&export_free_object)),
		static_cast<int32_t>(reinterpret_cast<intptr_t>(&export_load_script)),
		static_cast<int32_t>(reinterpret_cast<intptr_t>(&export_call_held)),
		static_cast<int32_t>(reinterpret_cast<intptr_t>(&export_grow_values)),
		static_cast<int32_t>(reinterpret_cast<intptr_t>(&export_grow_bytes)),
		static_cast<int32_t>(reinterpret_cast<intptr_t>(&export_set_up_reachable)),
		static_cast<int32_t>(reinterpret_cast<intptr_t>(&export_add_pack_modules)),
	};
}

}
