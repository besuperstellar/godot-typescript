#include "language.h"

#include <algorithm>
#include <iterator>
#include <map>
#include <memory>
#include <string>

#include <godot_cpp/classes/class_db_singleton.hpp>
#include <godot_cpp/classes/engine.hpp>
#include <godot_cpp/classes/engine_debugger.hpp>
#include <godot_cpp/classes/file_access.hpp>
#include <godot_cpp/classes/os.hpp>
#include <godot_cpp/classes/resource_loader.hpp>
#include <godot_cpp/classes/resource_saver.hpp>
#include <godot_cpp/variant/utility_functions.hpp>

#include "bindings.h"
#include "script_files.h"
#include "threads.h"

namespace godot {

TypeScriptLanguage* TypeScriptLanguage::singleton = nullptr;

namespace {

struct Instance {
	TypeScript* script = nullptr;
	Ref<TypeScript> script_reference;
	GDExtensionObjectPtr owner = nullptr;
	// The owner's binding, whose wrapper is the instance's JavaScript object; null until that object is made.
	jsb::Binding* binding = nullptr;
	// Made off the main thread, it starts as a placeholder (src/shared/placeholders.h). Godot's own notion of a
	// placeholder is the editor's PlaceHolderScriptInstance: instance_is_placeholder stays false for ours, since true
	// changes how Object::get and set treat the instance.
	PlaceholderState placeholder;
};

const StringName& empty_name() {
	static StringName empty;
	return empty;
}

const void* name_data(const StringName& name) {
	return *static_cast<const void* const*>(name._native_ptr());
}

Object* owner_object(const Instance* instance) {
	return static_cast<Object*>(godot::internal::get_object_instance_binding(instance->owner));
}

// The declarations an instance answers with on this thread: its placeholder's until it is set up, then its script's.
std::shared_ptr<const ScriptDeclarations> instance_declarations(const Instance* instance) {
	if (instance->placeholder.made_off_main_thread) {
		std::lock_guard<std::mutex> lock(placeholder_mutex);
		if (instance->placeholder.state != InstanceState::live) return instance->placeholder.declarations;
	}
	return instance->script->declarations_here();
}

// JavaScript's object for a script instance, made around its existing owner. The main thread's _instance_create and
// a placeholder's set-up both make it here.
bool construct_instance(Instance* instance) {
	if (!jsb::on_main_thread()) {
		count(thread_counters.constructed_off_main_thread);
		return false;
	}
	TypeScript* script = instance->script;
	script->ensure();
	if (!script->valid) UtilityFunctions::push_error("TypeScript: ", script->error);
	if (!script->valid || !jsb::script_engine::start()) return false;
	jsb::Binding* binding = jsb::binding_of(instance->owner);
	if (!jsb::script_engine::instantiate(*binding, script->class_ref)) return false;
	instance->binding = binding;
	return true;
}

bool script_set(Instance* instance, const StringName& name, const Variant& value);

// Main thread: makes a placeholder's JavaScript object and applies what was recorded on it.
bool set_up(Instance* instance, PlaceholderSetUpBy by) {
	TypeScript* script = instance->script;
	SetUpActions actions;
	actions.construct = [instance, script]() {
		if (!construct_instance(instance)) return false;
		std::lock_guard<std::mutex> lock(placeholder_mutex);
		instance->placeholder.declarations = script->declarations;
		return true;
	};
	actions.set_on_script = [instance](const StringName& name, const Variant& value) { return script_set(instance, name, value); };
	actions.set_on_owner = [instance](const StringName& name, const Variant& value) { owner_object(instance)->set(name, value); };
	actions.report_unknown = [script](const StringName& name) {
		UtilityFunctions::push_warning("TypeScript: ", script->get_path(), ": '", name, "' was set while loading off the main thread, but the script has no such property");
	};
	return set_up_placeholder(instance->placeholder, actions, by);
}

// The fast path: an instance made on the main thread tests one bool; one that was a placeholder reads an atomic, and
// takes the lock only while the main thread has work for it.
bool needs_set_up(const Instance* instance) {
	return instance->placeholder.made_off_main_thread && instance->placeholder.needs_main.load(std::memory_order_acquire);
}

bool is_owner_property(const Instance* instance, const StringName& name) {
	return String(name).begins_with("metadata/") || (instance->placeholder.native_names != nullptr && instance->placeholder.native_names->has(name));
}

bool is_waiting(const Instance* instance) {
	if (!instance->placeholder.made_off_main_thread) return false;
	std::lock_guard<std::mutex> lock(placeholder_mutex);
	return instance->placeholder.state == InstanceState::placeholder;
}

void refuse_off_main_thread(const Instance* instance, const char* what) {
	UtilityFunctions::push_error("TypeScript: ", instance->script->get_path(), ": ", what, " off the main thread was refused; JavaScript runs on the main thread only");
}

bool script_set(Instance* instance, const StringName& name, const Variant& value) {
	if (instance->binding == nullptr || !jsb::script_engine::started()) return false;
	const ScriptDeclarations& declarations = *instance->script->declarations;
	const int* found = declarations.property_index.getptr(name);
	if (found != nullptr && !declarations.properties[*found].press.is_empty()) return false;
	bool exported = found != nullptr;
	if (!exported && instance->script->has_native_property(name)) return false;
	if (!exported && instance->script->is_signal_name(name)) return false;
	return jsb::script_engine::set(*instance->binding, instance->script->class_ref, name, exported, value);
}

GDExtensionBool instance_set(GDExtensionScriptInstanceDataPtr data, GDExtensionConstStringNamePtr name_pointer, GDExtensionConstVariantPtr value_pointer) {
	Instance* instance = static_cast<Instance*>(data);
	const StringName& name = *static_cast<const StringName*>(name_pointer);
	if (!jsb::on_main_thread()) {
#ifdef TYPESCRIPT_TSAN_POSITIVE_CONTROL
		// test/threads/run_tsan.sh --positive-control: the recording path without its lock, so ThreadSanitizer must
		// report races here. No other build defines it.
		std::unique_lock<std::mutex> lock(placeholder_mutex, std::defer_lock);
#else
		std::lock_guard<std::mutex> lock(placeholder_mutex);
#endif
		switch (off_thread_set(instance->placeholder, name)) {
			case OffThreadSet::record:
				record_set(instance->placeholder, name, *static_cast<const Variant*>(value_pointer));
				return true;
			case OffThreadSet::leave_to_owner:
				return false;
			case OffThreadSet::refuse:
				break;
		}
		refuse_off_main_thread(instance, (String("setting '") + name + "'").utf8().get_data());
		return false;
	}
	if (needs_set_up(instance)) {
		// A native property, or metadata, is the object's own: no set-up.
		if (is_waiting(instance) && is_owner_property(instance, name) && !instance->script->declarations_here()->property_index.has(name)) return false;
		set_up(instance, PlaceholderSetUpBy::use);
	}
	return script_set(instance, name, *static_cast<const Variant*>(value_pointer));
}

bool script_get(Instance* instance, const StringName& name, Variant& result) {
	if (instance->binding == nullptr || !jsb::script_engine::started()) return false;
	const ScriptDeclarations& declarations = *instance->script->declarations;
	const int* found = declarations.property_index.getptr(name);
	// A tool button calls the script's method by name, as Godot's Callable of an object and a method does.
	if (found != nullptr && !declarations.properties[*found].press.is_empty()) {
		result = Callable(owner_object(instance), declarations.properties[*found].press);
		return true;
	}
	bool exported = found != nullptr;
	if (!exported && instance->script->has_native_property(name)) return false;
	if (!exported && instance->script->is_signal_name(name)) {
		result = Signal(owner_object(instance), name);
		return true;
	}
	return jsb::script_engine::get(*instance->binding, instance->script->class_ref, name, exported, result);
}

// What a read answers without JavaScript: the last recorded value, else (before set-up) the declared default, else a
// declared signal. Never holds placeholder_mutex across default_of, which can load a resource.
bool placeholder_get(Instance* instance, const StringName& name, Variant& result) {
	std::shared_ptr<const ScriptDeclarations> tables;
	bool live = false;
	{
		std::lock_guard<std::mutex> lock(placeholder_mutex);
		if (recorded_value(instance->placeholder, name, result)) return true;
		tables = instance->placeholder.declarations;
		live = instance->placeholder.state == InstanceState::live;
	}
	if (tables == nullptr) return false;
	const int* found = tables->property_index.getptr(name);
	if (found != nullptr && tables->properties[*found].press.is_empty()) {
		// Once set up, the value is JavaScript's, and a declared default is not it.
		if (live) return false;
		result = instance->script->default_of(tables, *found);
		return true;
	}
	if (!tables->signal_names.has(name)) return false;
	result = Signal(owner_object(instance), name);
	return true;
}

GDExtensionBool instance_get(GDExtensionScriptInstanceDataPtr data, GDExtensionConstStringNamePtr name_pointer, GDExtensionVariantPtr result_pointer) {
	Instance* instance = static_cast<Instance*>(data);
	const StringName& name = *static_cast<const StringName*>(name_pointer);
	Variant& result = *static_cast<Variant*>(result_pointer);
	if (!jsb::on_main_thread()) {
		if (!instance->placeholder.made_off_main_thread) {
			refuse_off_main_thread(instance, (String("reading '") + name + "'").utf8().get_data());
			return false;
		}
		if (placeholder_get(instance, name, result)) return true;
		bool live = false;
		{
			std::lock_guard<std::mutex> lock(placeholder_mutex);
			live = instance->placeholder.state == InstanceState::live;
		}
		if (live && !is_owner_property(instance, name)) refuse_off_main_thread(instance, (String("reading '") + name + "'").utf8().get_data());
		return false;
	}
	if (needs_set_up(instance)) {
		if (is_waiting(instance)) {
			if (placeholder_get(instance, name, result)) return true;
			// The object's own property: no set-up.
			if (is_owner_property(instance, name) && !instance->script->declarations_here()->property_index.has(name)) return false;
		}
		set_up(instance, PlaceholderSetUpBy::use);
	}
	return script_get(instance, name, result);
}

// A list Godot reads after the call returns: one block holding the declarations that own the names, then the
// copied array, so a recompile can't free what the engine is still reading.
using HeldDeclarations = std::shared_ptr<const ScriptDeclarations>;

template <typename Info>
constexpr size_t kept_list_header() {
	return (sizeof(HeldDeclarations) + alignof(Info) - 1) / alignof(Info) * alignof(Info);
}

template <typename Info>
const Info* keep_list(HeldDeclarations declarations, const std::vector<Info>& infos, uint32_t* count) {
	*count = static_cast<uint32_t>(infos.size());
	if (infos.empty()) return nullptr;
	char* block = new char[kept_list_header<Info>() + sizeof(Info) * infos.size()];
	new (block) HeldDeclarations(std::move(declarations));
	Info* kept = reinterpret_cast<Info*>(block + kept_list_header<Info>());
	std::copy(infos.begin(), infos.end(), kept);
	return kept;
}

template <typename Info>
void free_kept_list(const Info* infos) {
	if (infos == nullptr) return;
	char* block = reinterpret_cast<char*>(const_cast<Info*>(infos)) - kept_list_header<Info>();
	reinterpret_cast<HeldDeclarations*>(block)->~HeldDeclarations();
	delete[] block;
}

const GDExtensionPropertyInfo* instance_property_list(GDExtensionScriptInstanceDataPtr data, uint32_t* count) {
	std::shared_ptr<const ScriptDeclarations> declarations = instance_declarations(static_cast<Instance*>(data));
	if (declarations == nullptr) {
		*count = 0;
		return nullptr;
	}
	return keep_list(declarations, declarations->property_infos, count);
}

void instance_free_property_list(GDExtensionScriptInstanceDataPtr, const GDExtensionPropertyInfo* list, uint32_t) {
	free_kept_list(list);
}

GDExtensionBool instance_property_can_revert(GDExtensionScriptInstanceDataPtr, GDExtensionConstStringNamePtr) {
	return false;
}

GDExtensionBool instance_property_get_revert(GDExtensionScriptInstanceDataPtr, GDExtensionConstStringNamePtr, GDExtensionVariantPtr) {
	return false;
}

GDExtensionObjectPtr instance_owner(GDExtensionScriptInstanceDataPtr data) {
	return static_cast<Instance*>(data)->owner;
}

void instance_property_state(GDExtensionScriptInstanceDataPtr data, GDExtensionScriptInstancePropertyStateAdd add, void* userdata) {
	std::shared_ptr<const ScriptDeclarations> declarations = instance_declarations(static_cast<Instance*>(data));
	if (declarations == nullptr) return;
	for (const TypeScriptProperty& property : declarations->properties) {
		if (property.is_group()) continue;
		Variant value;
		if (instance_get(data, &property.name, &value)) add(&property.name, &value, userdata);
	}
}

const GDExtensionMethodInfo* instance_method_list(GDExtensionScriptInstanceDataPtr data, uint32_t* count) {
	std::shared_ptr<const ScriptDeclarations> declarations = instance_declarations(static_cast<Instance*>(data));
	if (declarations == nullptr) {
		*count = 0;
		return nullptr;
	}
	return keep_list(declarations, declarations->method_infos, count);
}

void instance_free_method_list(GDExtensionScriptInstanceDataPtr, const GDExtensionMethodInfo* list, uint32_t) {
	free_kept_list(list);
}

GDExtensionVariantType instance_property_type(GDExtensionScriptInstanceDataPtr data, GDExtensionConstStringNamePtr name_pointer, GDExtensionBool* valid) {
	std::shared_ptr<const ScriptDeclarations> declarations = instance_declarations(static_cast<Instance*>(data));
	const int* found = declarations == nullptr ? nullptr : declarations->property_index.getptr(*static_cast<const StringName*>(name_pointer));
	*valid = found != nullptr;
	return found ? static_cast<GDExtensionVariantType>(declarations->properties[*found].type) : GDEXTENSION_VARIANT_TYPE_NIL;
}

GDExtensionBool instance_validate_property(GDExtensionScriptInstanceDataPtr, GDExtensionPropertyInfo*) {
	return false;
}

GDExtensionBool instance_has_method(GDExtensionScriptInstanceDataPtr data, GDExtensionConstStringNamePtr name_pointer) {
	std::shared_ptr<const ScriptDeclarations> declarations = instance_declarations(static_cast<Instance*>(data));
	return declarations != nullptr && declarations->has_method(*static_cast<const StringName*>(name_pointer));
}

GDExtensionInt instance_method_argument_count(GDExtensionScriptInstanceDataPtr data, GDExtensionConstStringNamePtr name_pointer, GDExtensionBool* valid) {
	std::shared_ptr<const ScriptDeclarations> declarations = instance_declarations(static_cast<Instance*>(data));
	const int* found = declarations == nullptr ? nullptr : declarations->method_index.getptr(*static_cast<const StringName*>(name_pointer));
	*valid = found != nullptr;
	return found ? declarations->methods[*found].argument_count : 0;
}

// Made with the language and freed with it: Godot's types can't outlive the extension, and a function-local static
// StringName would be destroyed at exit, after the engine's StringName table, and abort the process.
struct LanguageState {
	StringName ready = "_ready";
	StringName notification = "_notification";
	std::mutex warned_mutex;
	HashSet<String> warned_about_notifications; // scripts whose notification off the main thread was dropped
};
std::unique_ptr<LanguageState> language_state;

const StringName& ready_name() {
	return language_state->ready;
}

const StringName& notification_name() {
	return language_state->notification;
}

// GDScript's @onready: the engine calls _ready through the script instance whether or not the script defines it, and
// the onready fields are set just before, in declaration order, base class first.
void fill_onready_fields(Instance* instance) {
	std::shared_ptr<const ScriptDeclarations> declarations = instance->script->declarations;
	for (const StringName& name : declarations->onready_names) jsb::script_engine::resolve_onready(*instance->binding, instance->script->class_ref, name);
}

// An engine virtual the script lacks (Godot calls _set_path_cache through every scripted resource a
// CACHE_MODE_IGNORE load makes, whether or not the script defines it). Blind, a name starting with '_' is taken for
// one, so a missing entry doesn't turn every engine virtual into an error, and any other name is a real call.
bool lacks_method(const ScriptDeclarations* declarations, const StringName& name) {
	if (declarations == nullptr) return String(name).begins_with("_");
	return !declarations->has_method(name) && !(name == ready_name() && !declarations->onready_names.empty());
}

void instance_call(GDExtensionScriptInstanceDataPtr data, GDExtensionConstStringNamePtr name_pointer, const GDExtensionConstVariantPtr* arguments, GDExtensionInt count, GDExtensionVariantPtr result, GDExtensionCallError* error) {
	Instance* instance = static_cast<Instance*>(data);
	const StringName& name = *static_cast<const StringName*>(name_pointer);
	if (!jsb::on_main_thread()) {
		error->error = GDEXTENSION_CALL_ERROR_INVALID_METHOD;
		std::shared_ptr<const ScriptDeclarations> declarations = instance_declarations(instance);
		if (lacks_method(declarations.get(), name)) {
			godot::count(thread_counters.missing_methods_off_main_thread);
			return;
		}
		godot::count(thread_counters.calls_refused_off_main_thread);
		UtilityFunctions::push_error("TypeScript: ", instance->script->get_path(), ": '", name, "' was called off the main thread; JavaScript runs on the main thread only");
		return;
	}
	if (needs_set_up(instance)) {
		// Not a first use: the engine asking for a virtual the script lacks.
		if (lacks_method(instance->script->declarations_here().get(), name)) {
			error->error = GDEXTENSION_CALL_ERROR_INVALID_METHOD;
			return;
		}
		set_up(instance, PlaceholderSetUpBy::use);
	}
	bool started = jsb::script_engine::started();
	if (!instance->script->declarations->onready_names.empty() && started && instance->binding != nullptr && name == ready_name()) fill_onready_fields(instance);
	const int* found = instance->script->method_by_name_data.getptr(name_data(name));
	if (found == nullptr || !started || instance->binding == nullptr) {
		error->error = GDEXTENSION_CALL_ERROR_INVALID_METHOD;
		return;
	}
	error->error = GDEXTENSION_CALL_OK;
	if (jsb::script_engine::call(*instance->binding, instance->script->class_ref, *found, arguments, static_cast<int32_t>(count), result) == jsb::script_engine::CallResult::NO_METHOD)
		error->error = GDEXTENSION_CALL_ERROR_INVALID_METHOD;
}

void instance_notification(GDExtensionScriptInstanceDataPtr data, int32_t what, GDExtensionBool) {
	Instance* instance = static_cast<Instance*>(data);
	if (!jsb::on_main_thread()) {
		// By the time the main thread could deliver it, the object may be gone (a worker freeing a resource), so
		// nothing is queued.
		std::shared_ptr<const ScriptDeclarations> declarations = instance_declarations(instance);
		if (declarations == nullptr || !declarations->has_method(notification_name())) return;
		godot::count(thread_counters.notifications_dropped);
		std::lock_guard<std::mutex> lock(language_state->warned_mutex);
		if (language_state->warned_about_notifications.has(instance->script->get_path())) return;
		language_state->warned_about_notifications.insert(instance->script->get_path());
		UtilityFunctions::push_warning("TypeScript: ", instance->script->get_path(), ": a notification sent off the main thread does not reach _notification; JavaScript runs on the main thread only");
		return;
	}
	instance->script->ensure();
	if (!instance->script->has_notification) return;
	Variant argument(what);
	const GDExtensionConstVariantPtr arguments[1] = {argument._native_ptr()};
	Variant result;
	GDExtensionCallError error;
	instance_call(data, &notification_name(), arguments, 1, result._native_ptr(), &error);
}

void instance_to_string(GDExtensionScriptInstanceDataPtr, GDExtensionBool* valid, GDExtensionStringPtr) {
	*valid = false;
}

void instance_refcount_incremented(GDExtensionScriptInstanceDataPtr) {}

GDExtensionBool instance_refcount_decremented(GDExtensionScriptInstanceDataPtr) {
	return true;
}

GDExtensionObjectPtr instance_script(GDExtensionScriptInstanceDataPtr data) {
	return static_cast<Instance*>(data)->script->_owner;
}

GDExtensionBool instance_is_placeholder(GDExtensionScriptInstanceDataPtr) {
	return false;
}

GDExtensionScriptLanguagePtr instance_language(GDExtensionScriptInstanceDataPtr) {
	return TypeScriptLanguage::get_singleton()->_owner;
}

// Main thread. The binding work applies only while the owner lives: an instance freed off the main thread is
// released here a frame later, after its object is gone.
void release_instance(Instance* instance, bool owner_alive) {
	instance->binding = nullptr;
	jsb::Binding* binding = !jsb::script_engine::started() || !owner_alive ? nullptr : jsb::existing_binding(instance->owner);
	if (binding != nullptr && !binding->ref_counted) {
		binding->scripted = false;
		if (binding->wrapped) jsb::update_strength(binding);
	}
	delete instance;
}

void instance_free(GDExtensionScriptInstanceDataPtr data) {
	Instance* instance = static_cast<Instance*>(data);
	{
		std::lock_guard<std::mutex> lock(instance->script->instances_mutex);
		instance->script->instances.erase(instance->owner);
	}
	if (instance->placeholder.made_off_main_thread) {
		std::lock_guard<std::mutex> lock(placeholder_mutex);
		placeholder_freed(instance->placeholder);
	}
	if (jsb::on_main_thread()) {
		release_instance(instance, true);
		return;
	}
	if (instance->binding == nullptr) {
		delete instance;
		return;
	}
	jsb::release_on_main_thread([instance]() { release_instance(instance, false); });
}

const GDExtensionScriptInstanceInfo3 instance_info = {
	instance_set,
	instance_get,
	instance_property_list,
	instance_free_property_list,
	nullptr,
	instance_property_can_revert,
	instance_property_get_revert,
	instance_owner,
	instance_property_state,
	instance_method_list,
	instance_free_method_list,
	instance_property_type,
	instance_validate_property,
	instance_has_method,
	instance_method_argument_count,
	instance_call,
	instance_notification,
	instance_to_string,
	instance_refcount_incremented,
	instance_refcount_decremented,
	instance_script,
	instance_is_placeholder,
	instance_set,
	instance_get,
	instance_language,
	instance_free,
};

Instance* our_instance(Object* object) {
	if (object == nullptr || TypeScriptLanguage::get_singleton() == nullptr) return nullptr;
	return static_cast<Instance*>(godot::gdextension_interface::object_get_script_instance(object->_owner, TypeScriptLanguage::get_singleton()->_owner));
}

}

PlaceholderState* placeholder_state_of(Object* object) {
	Instance* instance = our_instance(object);
	return instance != nullptr && instance->placeholder.made_off_main_thread ? &instance->placeholder : nullptr;
}

void set_up_placeholder_of(Object* object, PlaceholderSetUpBy by) {
	Instance* instance = our_instance(object);
	if (instance != nullptr && needs_set_up(instance)) set_up(instance, by);
}

bool set_up_placeholder_of_owner(GDExtensionObjectPtr owner) {
	Instance* instance = static_cast<Instance*>(godot::gdextension_interface::object_get_script_instance(owner, TypeScriptLanguage::get_singleton()->_owner));
	if (instance == nullptr || !is_waiting(instance)) return false;
	return set_up(instance, PlaceholderSetUpBy::use);
}

TypeScript::~TypeScript() {
	release_class_ref();
}

void TypeScript::release_class_ref() {
	if (class_ref < 0) return;
	jsb::script_engine::ClassRef released = class_ref;
	class_ref = -1;
	if (jsb::on_main_thread()) jsb::script_engine::release_class(released);
	else jsb::release_on_main_thread([released]() { jsb::script_engine::release_class(released); });
}

void TypeScript::_bind_methods() {
	ClassDB::bind_static_method("TypeScript", D_METHOD("runtime_statistics", "drain"), &TypeScript::runtime_statistics, DEFVAL(true));
	ClassDB::bind_static_method("TypeScript", D_METHOD("collect_garbage"), &TypeScript::collect_garbage);
	ClassDB::bind_static_method("TypeScript", D_METHOD("thread_statistics"), &TypeScript::thread_statistics);
	ClassDB::bind_static_method("TypeScript", D_METHOD("is_waiting_for_set_up", "object"), &TypeScript::is_waiting_for_set_up);
}

namespace {

bool refuse_off_main_thread() {
	if (jsb::on_main_thread()) return false;
	UtilityFunctions::push_error("JavaScript runs on the main thread only; a call from another thread was refused");
	return true;
}

}

Dictionary TypeScript::runtime_statistics(bool drain) {
	if (!jsb::script_engine::started() || refuse_off_main_thread()) return Dictionary();
	Dictionary statistics;
	statistics["release"] = jsb::release_statistics(drain);
	jsb::script_engine::add_engine_statistics(statistics, drain);
	return statistics;
}

bool TypeScript::collect_garbage() {
	if (!jsb::script_engine::started()) return true;
	if (refuse_off_main_thread()) return false;
	return jsb::script_engine::collect_garbage();
}

Dictionary TypeScript::thread_statistics() {
	return godot::thread_statistics();
}

bool TypeScript::is_waiting_for_set_up(Object* object) {
	Instance* instance = our_instance(object);
	return instance != nullptr && is_waiting(instance);
}

void TypeScript::ensure() const {
	if (!compiled) const_cast<TypeScript*>(this)->compile();
}

std::shared_ptr<const ScriptDeclarations> TypeScript::declarations_here() const {
	if (jsb::on_main_thread()) {
		ensure();
		return declarations;
	}
	String warning;
	std::shared_ptr<const ScriptDeclarations> found;
	{
		std::lock_guard<std::mutex> lock(declarations_mutex);
		if (compiled_declarations) return declarations;
		if (!looked_up) {
			looked_up = true;
			lookup = look_up_declarations(module_path());
			if (lookup.declarations == nullptr)
				warning = String("TypeScript: ") + module_path() + " " + lookup.reason + ". Loaded off the main thread, its objects keep every value set on them and check them when the script is set up on the main thread.";
		}
		found = lookup.declarations;
	}
	if (!warning.is_empty()) UtilityFunctions::push_warning(warning);
	return found;
}

void TypeScript::compile() {
	compiled = true;
	valid = false;
	method_by_name_data.clear();
	{
		std::lock_guard<std::mutex> lock(declarations_mutex);
		declarations = std::make_shared<const ScriptDeclarations>();
		compiled_declarations = false;
	}
	native_property_names.reset();
	checked_shadowed_fields = false;
	checked_field_initializers = false;
	has_notification = false;
	{
		std::lock_guard<std::mutex> lock(defaults_mutex);
		defaults_declarations.reset();
		default_resources.clear();
		default_loading_on.clear();
		default_failed.clear();
	}
	String path = module_path();
	if (!jsb::script_engine::start()) {
		error = path + String(": the JavaScript runtime has shut down");
		return;
	}
	// The engine reports its own failures; a compile error names its file, line and column, an evaluation error the
	// import that failed.
	StringName base;
	if (!jsb::script_engine::load_class(*this, base, error)) return;
	base_type = base;
	native_property_names = godot::native_property_names_of(base_type);
	// The class's entry from src/js/declarations.js: what script() declared, merged base first, with static rpc and
	// static buttons, and its methods; as JSON text, decoded as the declarations file's entries are.
	String entry_json;
	if (!jsb::script_engine::declaration_entry(class_ref, path, entry_json, error)) return;
	PackedStringArray warnings;
	std::shared_ptr<const ScriptDeclarations> tables = declarations_from_entry(entry_json, get_path(), warnings, error);
	for (const String& warning : warnings) UtilityFunctions::push_error(warning);
	if (tables == nullptr) {
		error = path + String(": ") + error;
		UtilityFunctions::push_error("TypeScript: ", error);
		return;
	}
	if (String(tables->base_type) != String(base_type)) {
		error = path + String(": its declaration names the base class ") + String(tables->base_type) + ", and the class extends " + String(base_type);
		UtilityFunctions::push_error("TypeScript: ", error);
		return;
	}
	if (!jsb::script_engine::set_methods(class_ref, tables->methods, error)) {
		UtilityFunctions::push_error("TypeScript: ", error);
		return;
	}
	for (size_t at = 0; at < tables->methods.size(); ++at) method_by_name_data.insert(name_data(tables->methods[at].name), static_cast<int>(at));
	has_notification = tables->has_method(notification_name());
	{
		std::lock_guard<std::mutex> lock(defaults_mutex);
		defaults_declarations = tables;
		default_resources.resize(tables->properties.size());
		default_loading_on.resize(tables->properties.size());
		default_failed.resize(tables->properties.size());
	}
	{
		std::lock_guard<std::mutex> lock(declarations_mutex);
		declarations = tables;
		compiled_declarations = true;
	}
	bool writes_declarations = Engine::get_singleton()->is_editor_hint() && !get_path().is_empty();
	put_compiled_declarations(path, tables, entry_json, writes_declarations ? jsb::script_engine::module_sources(class_ref, path) : Dictionary());
	valid = true;
}

// Never holds defaults_mutex across the load: loading a scripted resource can ask this script for the same default
// on this thread (its constructor installs its defaults), and std::mutex is not re-entrant. That inner ask gets null,
// as Godot's own reference cycles do. So does an ask made while Godot itself is loading the default on this thread
// (the default .tres loaded first): Godot refuses that load as a cycle, and the next ask finds the default cached.
// The held defaults follow the declarations last asked about: a placeholder's, from the declarations file, until the
// script compiles.
Variant TypeScript::default_of(const std::shared_ptr<const ScriptDeclarations>& tables, int property) const {
	if (tables == nullptr || property < 0 || property >= static_cast<int>(tables->properties.size())) return Variant();
	const TypeScriptProperty& entry = tables->properties[property];
	if (entry.default_path.is_empty()) return entry.default_value;
	std::thread::id here = std::this_thread::get_id();
	ResourceLoader* loader = ResourceLoader::get_singleton();
	bool held_here = true;
	{
		std::lock_guard<std::mutex> lock(defaults_mutex);
		if (defaults_declarations == nullptr) {
			defaults_declarations = tables;
			default_resources.assign(tables->properties.size(), Ref<Resource>());
			default_loading_on.assign(tables->properties.size(), {});
			default_failed.assign(tables->properties.size(), false);
		}
		held_here = defaults_declarations == tables;
	}
	// Declarations the held defaults no longer follow (a placeholder's file entry, after a compile): loaded, not held.
	if (!held_here) return loader->load(entry.default_path, entry.class_name);
	{
		std::lock_guard<std::mutex> lock(defaults_mutex);
		if (defaults_declarations != tables) return Variant();
		if (default_resources[property].is_valid()) return default_resources[property];
		std::vector<std::thread::id>& loading = default_loading_on[property];
		if (default_failed[property] || std::find(loading.begin(), loading.end(), here) != loading.end()) return Variant();
		loading.push_back(here);
	}
	Ref<Resource> loaded = loader->load(entry.default_path, entry.class_name);
	bool cyclic = loaded.is_null() && loader->exists(entry.default_path, entry.class_name);
	String problem;
	if (loaded.is_null() && !cyclic)
		problem = String("its default ") + entry.default_path + " did not load";
	else if (loaded.is_valid() && !loaded->is_class(entry.class_name))
		problem = String("its default ") + entry.default_path + " is a " + loaded->get_class() + ", not a " + String(entry.class_name);
	Variant held;
	{
		std::lock_guard<std::mutex> lock(defaults_mutex);
		if (defaults_declarations != tables) return problem.is_empty() ? Variant(loaded) : Variant();
		std::vector<std::thread::id>& loading = default_loading_on[property];
		loading.erase(std::find(loading.begin(), loading.end(), here));
		if (problem.is_empty() && loaded.is_valid() && default_resources[property].is_null()) default_resources[property] = loaded;
		if (!problem.is_empty()) default_failed[property] = true;
		held = default_resources[property];
	}
	if (!problem.is_empty()) UtilityFunctions::push_error("TypeScript: ", get_path(), ": ", entry.name, ": ", problem);
	return held;
}

Variant TypeScript::default_of(const StringName& name) const {
	std::shared_ptr<const ScriptDeclarations> tables = declarations_here();
	const int* found = tables == nullptr ? nullptr : tables->property_index.getptr(name);
	return found ? default_of(tables, *found) : Variant();
}

bool TypeScript::_editor_can_reload_from_file() { return true; }
void TypeScript::_placeholder_erased(void*) {}

bool TypeScript::_can_instantiate() const {
	if (!jsb::on_main_thread()) {
		std::shared_ptr<const ScriptDeclarations> tables = declarations_here();
		return tables == nullptr || tables->tool || !Engine::get_singleton()->is_editor_hint();
	}
	ensure();
	return valid && (declarations->tool || !Engine::get_singleton()->is_editor_hint());
}

Ref<Script> TypeScript::_get_base_script() const { return Ref<Script>(); }
StringName TypeScript::_get_global_name() const { return StringName(); }
bool TypeScript::_inherits_script(const Ref<Script>& script) const { return script.ptr() == this; }

StringName TypeScript::_get_instance_base_type() const {
	if (!jsb::on_main_thread()) {
		std::shared_ptr<const ScriptDeclarations> tables = declarations_here();
		return tables == nullptr ? StringName("Object") : tables->base_type;
	}
	ensure();
	return base_type;
}

void* TypeScript::_instance_create(Object* for_object) const {
	TypeScript* self = const_cast<TypeScript*>(this);
	Instance* instance = new Instance();
	instance->script = self;
	instance->script_reference = Ref<TypeScript>(self);
	instance->owner = for_object->_owner;
	if (jsb::on_main_thread()) {
		if (!construct_instance(instance)) {
			delete instance;
			return nullptr;
		}
	} else {
		instance->placeholder.declarations = declarations_here();
		instance->placeholder.native_names = godot::native_property_names_of(for_object->get_class());
		std::lock_guard<std::mutex> lock(placeholder_mutex);
		placeholder_made(instance->placeholder);
	}
	{
		std::lock_guard<std::mutex> lock(instances_mutex);
		self->instances.insert(instance->owner);
	}
	return godot::gdextension_interface::script_instance_create3(&instance_info, instance);
}

void* TypeScript::_placeholder_instance_create(Object* for_object) const {
	std::shared_ptr<const ScriptDeclarations> tables = declarations_here();
	void* placeholder = godot::gdextension_interface::placeholder_script_instance_create(TypeScriptLanguage::get_singleton()->_owner, _owner, for_object->_owner);
	Array properties = _get_script_property_list();
	Dictionary values;
	if (tables != nullptr)
		for (int at = 0; at < static_cast<int>(tables->properties.size()); ++at)
			if (!tables->properties[at].is_group()) values[tables->properties[at].name] = default_of(tables, at);
	godot::gdextension_interface::placeholder_script_instance_update(placeholder, properties._native_ptr(), values._native_ptr());
	return placeholder;
}

bool TypeScript::_instance_has(Object* object) const {
	std::lock_guard<std::mutex> lock(instances_mutex);
	return instances.count(object->_owner) > 0;
}
bool TypeScript::_has_source_code() const { return true; }
String TypeScript::_get_source_code() const { return source; }

void TypeScript::_set_source_code(const String& code) {
	source = code;
	compiled = false;
	release_class_ref();
	std::lock_guard<std::mutex> lock(declarations_mutex);
	looked_up = false;
	lookup = DeclarationsLookup();
}

String TypeScript::module_path() const { return get_path().is_empty() ? String("res://<inline script>.js") : get_path(); }

// Off the main thread the compile is left to the main thread, at the script's first use there.
Error TypeScript::_reload(bool) {
	if (!jsb::on_main_thread()) return OK;
	compile();
	return valid ? OK : ERR_PARSE_ERROR;
}

StringName TypeScript::_get_doc_class_name() const { return StringName(); }
TypedArray<Dictionary> TypeScript::_get_documentation() const { return TypedArray<Dictionary>(); }
String TypeScript::_get_class_icon_path() const {
	std::shared_ptr<const ScriptDeclarations> tables = declarations_here();
	return tables == nullptr ? String() : tables->icon_path;
}

bool TypeScript::_has_method(const StringName& name) const {
	std::shared_ptr<const ScriptDeclarations> tables = declarations_here();
	return tables != nullptr && tables->has_method(name);
}

bool TypeScript::_has_static_method(const StringName&) const { return false; }
Variant TypeScript::_get_script_method_argument_count(const StringName&) const { return Variant(); }

Dictionary TypeScript::_get_method_info(const StringName& name) const {
	Dictionary info;
	if (_has_method(name)) info["name"] = name;
	return info;
}

bool TypeScript::_is_tool() const {
	std::shared_ptr<const ScriptDeclarations> tables = declarations_here();
	return tables != nullptr && tables->tool;
}

bool TypeScript::_is_valid() const {
	if (!jsb::on_main_thread()) return true;
	ensure();
	return valid;
}

bool TypeScript::_is_abstract() const {
	std::shared_ptr<const ScriptDeclarations> tables = declarations_here();
	return tables != nullptr && tables->abstract;
}
ScriptLanguage* TypeScript::_get_language() const { return TypeScriptLanguage::get_singleton(); }

bool TypeScript::_has_script_signal(const StringName& name) const {
	std::shared_ptr<const ScriptDeclarations> tables = declarations_here();
	return tables != nullptr && tables->signal_names.has(name);
}

TypedArray<Dictionary> TypeScript::_get_script_signal_list() const {
	std::shared_ptr<const ScriptDeclarations> tables = declarations_here();
	return tables == nullptr ? TypedArray<Dictionary>() : tables->signal_list;
}

bool TypeScript::_has_property_default_value(const StringName& name) const {
	std::shared_ptr<const ScriptDeclarations> tables = declarations_here();
	return tables != nullptr && tables->property_index.has(name);
}

Variant TypeScript::_get_property_default_value(const StringName& name) const {
	return default_of(name);
}

void TypeScript::_update_exports() {}

TypedArray<Dictionary> TypeScript::_get_script_method_list() const {
	std::shared_ptr<const ScriptDeclarations> tables = declarations_here();
	TypedArray<Dictionary> list;
	if (tables == nullptr) return list;
	for (const ScriptMethod& method : tables->methods) {
		Dictionary entry;
		entry["name"] = method.name;
		list.push_back(entry);
	}
	return list;
}

TypedArray<Dictionary> TypeScript::_get_script_property_list() const {
	std::shared_ptr<const ScriptDeclarations> tables = declarations_here();
	TypedArray<Dictionary> list;
	if (tables == nullptr) return list;
	for (const GDExtensionPropertyInfo& property : tables->property_infos) {
		Dictionary entry;
		entry["name"] = *reinterpret_cast<const StringName*>(property.name);
		entry["type"] = static_cast<Variant::Type>(property.type);
		entry["class_name"] = *reinterpret_cast<const StringName*>(property.class_name);
		entry["hint"] = property.hint;
		entry["hint_string"] = *reinterpret_cast<const String*>(property.hint_string);
		entry["usage"] = property.usage;
		list.push_back(entry);
	}
	return list;
}

int32_t TypeScript::_get_member_line(const StringName&) const { return -1; }
Dictionary TypeScript::_get_constants() const { return Dictionary(); }
TypedArray<StringName> TypeScript::_get_members() const { return TypedArray<StringName>(); }
bool TypeScript::_is_placeholder_fallback_enabled() const { return false; }
Variant TypeScript::_get_rpc_config() const {
	std::shared_ptr<const ScriptDeclarations> tables = declarations_here();
	return tables == nullptr ? Dictionary() : tables->rpc_config;
}

TypeScriptLanguage::TypeScriptLanguage() {
	singleton = this;
	language_state = std::make_unique<LanguageState>();
}

TypeScriptLanguage::~TypeScriptLanguage() {
	singleton = nullptr;
	language_state.reset();
}

String TypeScriptLanguage::_get_name() const { return "TypeScript"; }
void TypeScriptLanguage::_init() {}
String TypeScriptLanguage::_get_type() const { return "TypeScript"; }
String TypeScriptLanguage::_get_extension() const { return "ts"; }
void TypeScriptLanguage::_finish() { jsb::script_engine::finish(); }

PackedStringArray TypeScriptLanguage::_get_reserved_words() const {
	PackedStringArray words;
	for (const char* word : {"break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do", "else", "export", "extends", "false", "finally", "for", "function", "if", "import", "in", "instanceof", "new", "null", "return", "super", "switch", "this", "throw", "true", "try", "typeof", "var", "void", "while", "with", "yield", "let", "static", "await"}) words.push_back(word);
	return words;
}

bool TypeScriptLanguage::_is_control_flow_keyword(const String& keyword) const {
	return keyword == "if" || keyword == "else" || keyword == "for" || keyword == "while" || keyword == "do" || keyword == "switch" || keyword == "case" || keyword == "break" || keyword == "continue" || keyword == "return" || keyword == "throw" || keyword == "try" || keyword == "catch" || keyword == "finally";
}

PackedStringArray TypeScriptLanguage::_get_comment_delimiters() const {
	PackedStringArray delimiters;
	delimiters.push_back("//");
	delimiters.push_back("/* */");
	return delimiters;
}

PackedStringArray TypeScriptLanguage::_get_doc_comment_delimiters() const {
	PackedStringArray delimiters;
	delimiters.push_back("/** */");
	return delimiters;
}

PackedStringArray TypeScriptLanguage::_get_string_delimiters() const {
	PackedStringArray delimiters;
	delimiters.push_back("\" \"");
	delimiters.push_back("' '");
	delimiters.push_back("` `");
	return delimiters;
}

namespace {

struct BuiltInTemplate {
	const char* inherit;
	const char* name;
	const char* description;
	const char* content;
};

const BuiltInTemplate BUILT_IN_TEMPLATES[] = {
	{"Object", "Empty", "An empty script class.", "_BASE_IMPORT_\n\nexport default class _CLASS_ extends _BASE_ {\n}\n"},
	{"Node", "Default", "Ready and process.", "_BASE_IMPORT_\n\nexport default class _CLASS_ extends _BASE_ {\n_TS_override _ready(): void {}\n\n_TS_override _process(delta: number): void {}\n}\n"},
};

// A file name as a class name: player-ship -> PlayerShip. Godot's to_pascal_case splits on '_' but not on '-'.
String class_name_of_file(const String& name) {
	String pascal = name.replace("-", "_").replace(".", "_").to_pascal_case();
	return pascal.is_valid_ascii_identifier() ? pascal : String("Script");
}

}

// The language has no named classes, so Godot passes the file's base name as class_name. The base is a class name,
// or an editor custom type's script path in quotes: a TypeScript one is imported, and a script of another language,
// which no import can load, gives way to its native base class.
Ref<Script> TypeScriptLanguage::_make_template(const String& p_template, const String& class_name, const String& base_class_name) const {
	String base = base_class_name;
	String unquoted = base.trim_prefix("\"").trim_suffix("\"");
	String base_import;
	if (unquoted.begins_with("res://") && jsb::is_script_path(unquoted, *jsb::current_module_settings())) {
		base = class_name_of_file(unquoted.get_file().get_basename());
		base_import = String("import ") + base + " from '" + unquoted + "';";
	} else {
		if (unquoted.begins_with("res://")) {
			Ref<Script> base_script = ResourceLoader::get_singleton()->load(unquoted);
			base = base_script.is_valid() ? String(base_script->get_instance_base_type()) : String("Object");
		}
		base_import = String("import { ") + base + " } from 'godot';";
	}
	String content = p_template.is_empty() ? String(BUILT_IN_TEMPLATES[0].content) : p_template;
	content = content.replace("_BASE_IMPORT_", base_import).replace("_BASE_", base).replace("_TS_", "\t").replace("_CLASS_", class_name_of_file(class_name));
	Ref<TypeScript> script;
	script.instantiate();
	script->_set_source_code(content);
	return script;
}

TypedArray<Dictionary> TypeScriptLanguage::_get_built_in_templates(const StringName& object) const {
	TypedArray<Dictionary> templates;
	for (int64_t id = 0; id < static_cast<int64_t>(std::size(BUILT_IN_TEMPLATES)); ++id) {
		const BuiltInTemplate& built_in = BUILT_IN_TEMPLATES[id];
		if (object != StringName(built_in.inherit)) continue;
		Dictionary entry;
		entry["inherit"] = built_in.inherit;
		entry["name"] = built_in.name;
		entry["description"] = built_in.description;
		entry["content"] = built_in.content;
		entry["id"] = id;
		entry["origin"] = 0;
		templates.push_back(entry);
	}
	return templates;
}

bool TypeScriptLanguage::_is_using_templates() { return true; }

Dictionary TypeScriptLanguage::_validate(const String&, const String&, bool, bool, bool, bool) const {
	Dictionary result;
	result["valid"] = true;
	result["errors"] = Array();
	result["warnings"] = Array();
	result["safe_lines"] = PackedInt32Array();
	return result;
}

String TypeScriptLanguage::_validate_path(const String& path) const {
	return jsb::why_not_a_script(path, *jsb::current_module_settings());
}
bool TypeScriptLanguage::_has_named_classes() const { return false; }
bool TypeScriptLanguage::_supports_builtin_mode() const { return false; }
bool TypeScriptLanguage::_supports_documentation() const { return false; }
bool TypeScriptLanguage::_can_inherit_from_file() const { return false; }
int32_t TypeScriptLanguage::_find_function(const String&, const String&) const { return -1; }
String TypeScriptLanguage::_make_function(const String&, const String& function_name, const PackedStringArray&) const { return function_name + String("() {\n}\n"); }
bool TypeScriptLanguage::_can_make_function() const { return false; }
Error TypeScriptLanguage::_open_in_external_editor(const Ref<Script>&, int32_t, int32_t) { return ERR_UNAVAILABLE; }
bool TypeScriptLanguage::_overrides_external_editor() { return false; }
ScriptLanguage::ScriptNameCasing TypeScriptLanguage::_preferred_file_name_casing() const { return ScriptLanguage::SCRIPT_NAME_CASING_KEBAB_CASE; }
Dictionary TypeScriptLanguage::_complete_code(const String&, const String&, Object*) const { return Dictionary(); }
Dictionary TypeScriptLanguage::_lookup_code(const String&, const String&, const String&, Object*) const { return Dictionary(); }
String TypeScriptLanguage::_auto_indent_code(const String& code, int32_t, int32_t) const { return code; }
void TypeScriptLanguage::_add_global_constant(const StringName&, const Variant&) {}
void TypeScriptLanguage::_add_named_global_constant(const StringName&, const Variant&) {}
void TypeScriptLanguage::_remove_named_global_constant(const StringName&) {}
void TypeScriptLanguage::_thread_enter() {}
void TypeScriptLanguage::_thread_exit() {}
bool TypeScriptLanguage::is_editor_debugger_active() const {
	EngineDebugger* debugger = EngineDebugger::get_singleton();
	return debugger != nullptr && debugger->is_active();
}

void TypeScriptLanguage::break_in_editor_debugger(const String& error, const std::vector<TypeScriptStackLevel>& levels) {
	if (!is_editor_debugger_active()) return;
	debug_error = error;
	debug_stack = levels;
	EngineDebugger::get_singleton()->script_debug(this, true, true);
	debug_stack.clear();
	debug_error = String();
}

String TypeScriptLanguage::_debug_get_error() const { return debug_error; }
int32_t TypeScriptLanguage::_debug_get_stack_level_count() const { return static_cast<int32_t>(debug_stack.size()); }
int32_t TypeScriptLanguage::_debug_get_stack_level_line(int32_t level) const { return level >= 0 && level < static_cast<int32_t>(debug_stack.size()) ? debug_stack[level].line : 0; }
String TypeScriptLanguage::_debug_get_stack_level_function(int32_t level) const { return level >= 0 && level < static_cast<int32_t>(debug_stack.size()) ? debug_stack[level].function : String(); }
String TypeScriptLanguage::_debug_get_stack_level_source(int32_t level) const { return level >= 0 && level < static_cast<int32_t>(debug_stack.size()) ? debug_stack[level].source : String(); }
Dictionary TypeScriptLanguage::_debug_get_stack_level_locals(int32_t, int32_t, int32_t) { return Dictionary(); }
Dictionary TypeScriptLanguage::_debug_get_stack_level_members(int32_t, int32_t, int32_t) { return Dictionary(); }
void* TypeScriptLanguage::_debug_get_stack_level_instance(int32_t) { return nullptr; }
Dictionary TypeScriptLanguage::_debug_get_globals(int32_t, int32_t) { return Dictionary(); }
String TypeScriptLanguage::_debug_parse_stack_level_expression(int32_t, const String&, int32_t, int32_t) { return String(); }
TypedArray<Dictionary> TypeScriptLanguage::_debug_get_current_stack_info() { return TypedArray<Dictionary>(); }
void TypeScriptLanguage::_reload_all_scripts() {}
void TypeScriptLanguage::_reload_scripts(const Array&, bool) {}
void TypeScriptLanguage::_reload_tool_script(const Ref<Script>&, bool) {}

namespace {

PackedStringArray script_extensions() {
	PackedStringArray extensions;
	extensions.push_back("ts");
	return extensions;
}

}

PackedStringArray TypeScriptLanguage::_get_recognized_extensions() const { return script_extensions(); }

TypedArray<Dictionary> TypeScriptLanguage::_get_public_functions() const { return TypedArray<Dictionary>(); }
Dictionary TypeScriptLanguage::_get_public_constants() const { return Dictionary(); }
TypedArray<Dictionary> TypeScriptLanguage::_get_public_annotations() const { return TypedArray<Dictionary>(); }
void TypeScriptLanguage::_profiling_start() {}
void TypeScriptLanguage::_profiling_stop() {}
void TypeScriptLanguage::_profiling_set_save_native_calls(bool) {}
int32_t TypeScriptLanguage::_profiling_get_accumulated_data(ScriptLanguageExtensionProfilingInfo*, int32_t) { return 0; }
int32_t TypeScriptLanguage::_profiling_get_frame_data(ScriptLanguageExtensionProfilingInfo*, int32_t) { return 0; }
void TypeScriptLanguage::_frame() {
	jsb::script_engine::frame();
	jsb::release_queued();
	if (Engine::get_singleton()->is_editor_hint()) write_declarations_file_if_changed();
}
bool TypeScriptLanguage::_handles_global_class_type(const String&) const { return false; }
Dictionary TypeScriptLanguage::_get_global_class_name(const String&) const { return Dictionary(); }

PackedStringArray TypeScriptLoader::_get_recognized_extensions() const { return script_extensions(); }

// ResourceFormatLoader's default check matches by file extension, which is "ts" for .d.ts and .worker.ts too.
bool TypeScriptLoader::_recognize_path(const String& path, const StringName& type) const {
	return jsb::is_script_path(path, *jsb::current_module_settings()) && (type == StringName() || _handles_type(type));
}

bool TypeScriptLoader::_handles_type(const StringName& type) const {
	return type == StringName("Script") || type == StringName("TypeScript");
}

String TypeScriptLoader::_get_resource_type(const String& path) const {
	return jsb::is_script_path(path, *jsb::current_module_settings()) ? String("TypeScript") : String();
}

Variant TypeScriptLoader::_load(const String& path, const String&, bool, int32_t) const {
	Ref<FileAccess> file = FileAccess::open(path, FileAccess::READ);
	if (file.is_null()) {
		Error error = FileAccess::get_open_error();
		UtilityFunctions::push_error("TypeScript: cannot open ", path, ": ", UtilityFunctions::error_string(error));
		return error;
	}
	Ref<TypeScript> script;
	script.instantiate();
	script->_set_source_code(file->get_as_text());
	return script;
}

// Reports static script imports and import.meta.resolve worker modules so scene exports pack them and editor dependency
// views list them (omitting "::TypeScript" on worker modules, which are not Script resources). Godot caches
// dependencies by mtime; TypeScriptEditorPlugin invalidates them when dependency_sources_hash changes.
PackedStringArray TypeScriptLoader::_get_dependencies(const String& path, bool add_types) const {
	PackedByteArray bytes = FileAccess::get_file_as_bytes(path);
	std::string_view text(reinterpret_cast<const char*>(bytes.ptr()), static_cast<size_t>(bytes.size()));
	std::shared_ptr<const jsb::ModuleSettings> settings = jsb::current_module_settings();
	PackedStringArray dependencies;
	for (const String& dependency : jsb::module_dependencies(text, path, *settings)) {
		bool script = jsb::is_script_path(dependency, *settings);
		dependencies.push_back(add_types && script ? dependency + String("::TypeScript") : dependency);
	}
	return dependencies;
}

namespace {

std::map<std::string, std::string> dock_move_renames;

}

void set_dock_move_renames(const std::map<std::string, std::string>& renames) { dock_move_renames = renames; }

jsb::ModuleBeforeMove read_module_before_move(const String& path, const String& old_path, const jsb::ModuleSettings& settings) {
	PackedByteArray bytes = FileAccess::get_file_as_bytes(path);
	return jsb::module_before_move(path, old_path, std::string(reinterpret_cast<const char*>(bytes.ptr()), static_cast<size_t>(bytes.size())), settings);
}

bool write_rewritten_module(const jsb::RewrittenModule& module) {
	String path = jsb::string_from_utf8(module.path);
	PackedByteArray bytes;
	bytes.resize(static_cast<int64_t>(module.text.size()));
	std::copy(module.text.begin(), module.text.end(), bytes.ptrw());
	Ref<FileAccess> file = FileAccess::open(path, FileAccess::WRITE);
	if (file.is_valid() && file->store_buffer(bytes)) return true;
	UtilityFunctions::push_error("TypeScript: could not write ", path, " to rewrite its imports of moved files");
	return false;
}

// Godot calls this after renaming files: in a FileSystem dock move, for each file whose cached dependencies name a
// moved file, and when it duplicates a folder or the Dependency Editor fixes a dependency. A dock move is planned
// whole by TypeScriptEditorPlugin, which also reaches the files Godot's cache doesn't list and the moved files' own
// imports, so the dock's calls, whose renames are its files_moved pairs, leave the file alone. A windowed editor makes
// them after that plan has rewritten the file, whose text read from a moved file's old path would resolve to the
// wrong files (docs/design.md, "The language"). Otherwise the plan is this file's alone, and typescript/imports stays
// as it is: a duplicated folder's map names the copies, and the originals' names keep their values. Any result but OK
// has Godot report "Unable to update dependencies", so a file that can't be written reports its own error and still
// gives OK.
Error TypeScriptLoader::_rename_dependencies(const String& path, const Dictionary& renames) const {
	std::map<std::string, std::string> renamed;
	String old_path = path;
	Array moved = renames.keys();
	for (int64_t at = 0; at < moved.size(); ++at) {
		String from = moved[at];
		String to = renames[from];
		renamed[jsb::utf8_std_string(from)] = jsb::utf8_std_string(to);
		if (to == path) old_path = from;
	}
	if (jsb::renames_of_dock_move(renamed, dock_move_renames)) return OK;
	std::shared_ptr<const jsb::ModuleSettings> settings = jsb::current_module_settings();
	for (const jsb::RewrittenModule& module : jsb::plan_import_rewrites(renamed, {read_module_before_move(path, old_path, *settings)}, *settings).modules)
		write_rewritten_module(module);
	return OK;
}

Error TypeScriptSaver::_save(const Ref<Resource>& resource, const String& path, uint32_t) {
	Ref<TypeScript> script = resource;
	if (script.is_null()) return ERR_INVALID_PARAMETER;
	Ref<FileAccess> file = FileAccess::open(path, FileAccess::WRITE);
	if (file.is_null()) return ERR_CANT_OPEN;
	file->store_string(script->source);
	return OK;
}

bool TypeScriptSaver::_recognize(const Ref<Resource>& resource) const {
	return Object::cast_to<TypeScript>(resource.ptr()) != nullptr;
}

PackedStringArray TypeScriptSaver::_get_recognized_extensions(const Ref<Resource>& resource) const {
	return _recognize(resource) ? script_extensions() : PackedStringArray();
}

namespace {

TypeScriptLanguage* registered_language = nullptr;
Ref<TypeScriptLoader> registered_loader;
Ref<TypeScriptSaver> registered_saver;

}

void register_language() {
	GDREGISTER_CLASS(TypeScriptLanguage);
	GDREGISTER_CLASS(TypeScript);
	GDREGISTER_CLASS(TypeScriptLoader);
	GDREGISTER_CLASS(TypeScriptSaver);
	registered_language = memnew(TypeScriptLanguage);
	Engine::get_singleton()->register_script_language(registered_language);
	registered_loader.instantiate();
	ResourceLoader::get_singleton()->add_resource_format_loader(registered_loader);
	registered_saver.instantiate();
	ResourceSaver::get_singleton()->add_resource_format_saver(registered_saver);
}

void unregister_language() {
	ResourceLoader::get_singleton()->remove_resource_format_loader(registered_loader);
	ResourceSaver::get_singleton()->remove_resource_format_saver(registered_saver);
	registered_loader.unref();
	registered_saver.unref();
	Engine::get_singleton()->unregister_script_language(registered_language);
	jsb::script_engine::shut_down();
	clear_declarations_table();
	clear_placeholder_caches();
	memdelete(registered_language);
	registered_language = nullptr;
}

}
