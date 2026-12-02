// The script engine's operations (src/shared/script_engine.h) on V8.
#include <memory>

#include <godot_cpp/classes/engine.hpp>
#include <godot_cpp/classes/file_access.hpp>
#include <godot_cpp/classes/project_settings.hpp>
#include <godot_cpp/classes/resource_loader.hpp>
#include <godot_cpp/variant/utility_functions.hpp>

#include "declarations.h"
#include "language.h"
#include "runtime.h"
#include "script_engine.h"

using godot::Dictionary;
using godot::PackedStringArray;
using godot::Ref;
using godot::String;
using godot::StringName;
using godot::TypeScript;
using godot::UtilityFunctions;
using godot::Variant;

namespace jsb {

namespace {

ScriptClass& slot_of(Runtime* rt, script_engine::ClassRef script_class) {
	return *rt->script_classes[static_cast<size_t>(script_class)];
}

// The warning for a module evaluated on demand. One that typescript/modules/evaluate_at_start names (a prefix ending
// in "/" names a folder, as in src/js/modules.js) but the declarations file's module list lacks was added since the
// list was written, and listing its folder again would not help.
String evaluated_on_demand_warning(const String& path, const PackedStringArray& evaluate_at_start, const PackedStringArray& listed_modules) {
	String warning = path + String(" was evaluated when Godot first needed it");
	bool named = false;
	for (const String& prefix : evaluate_at_start) named = named || (prefix.ends_with("/") ? path.begins_with(prefix) : path == prefix);
	if (named && !listed_modules.has(path))
		return warning + ", though typescript/modules/evaluate_at_start lists it. The module list in " + godot::DECLARATIONS_FILE +
				" is out of date: open the project in the editor, or run godot --headless --editor --path <project> -- --write-declarations";
	return warning + ". On the web a script's module must be evaluated ahead: list its folder in typescript/modules/evaluate_at_start, or call evaluate_ahead before loading it.";
}

struct ShadowedFieldsCheck {
	uint64_t script;
	v8::Global<v8::Object> object;
};

// Runs as a microtask (at the frame's checkpoint), so the instance's class fields exist: an object made with `new`
// in JS gets its script while its native base's constructor runs, before the fields are defined.
void warn_about_shadowed_fields(void* data) {
	std::unique_ptr<ShadowedFieldsCheck> check(static_cast<ShadowedFieldsCheck*>(data));
	Runtime* rt = Runtime::existing();
	TypeScript* script = godot::Object::cast_to<TypeScript>(godot::ObjectDB::get_instance(godot::ObjectID(check->script)));
	if (rt == nullptr || script == nullptr) return;
	v8::Isolate* isolate = rt->isolate;
	v8::HandleScope scope(isolate);
	v8::Local<v8::Context> local = rt->local_context();
	v8::Local<v8::Array> names;
	if (!check->object.Get(isolate)->GetOwnPropertyNames(local, v8::PropertyFilter::SKIP_SYMBOLS).ToLocal(&names)) return;
	for (uint32_t at = 0; at < names->Length(); ++at) {
		StringName name(string_from_js(isolate, names->Get(local, at).ToLocalChecked()));
		if (script->declarations->property_index.has(name) || !script->has_native_property(name)) continue;
		UtilityFunctions::push_warning("TypeScript: ", script->get_path(), ": the field '", name, "' hides ", script->base_type, ".", name,
				". The engine reads and writes the native property. Rename the field.");
	}
}

// A class field initialised beside its declaration (`speed = 5` with `speed: inspect(120)`) replaces the installed
// default in every instance, while the inspector and saved scenes still use the declared one.
void warn_about_contradicting_initializers(Runtime* rt, TypeScript* script, v8::Local<v8::Object> object) {
	v8::Local<v8::Context> local = rt->local_context();
	std::shared_ptr<const godot::ScriptDeclarations> declarations = script->declarations;
	for (int at = 0; at < static_cast<int>(declarations->properties.size()); ++at) {
		const godot::TypeScriptProperty& property = declarations->properties[at];
		if (property.is_group() || !property.press.is_empty()) continue;
		v8::Local<v8::Value> field;
		if (!object->Get(local, rt->property_key(property.name)).ToLocal(&field)) continue;
		Variant value = to_variant(field);
		Variant declared = script->default_of(at);
		// Compared as the engine reads it: '' is a NodePath for a NodePath property, 120 a float for a float one.
		bool converts = property.type != Variant::NIL && property.type != Variant::OBJECT && value.get_type() != property.type;
		Variant same;
		bool comparable = false;
		Variant::evaluate(Variant::OP_EQUAL, converts ? UtilityFunctions::type_convert(value, property.type) : value, declared, same, comparable);
		if (comparable && bool(same)) continue;
		UtilityFunctions::push_warning("TypeScript: ", script->get_path(), ": the field '", property.name, "' is initialised to ", value.stringify(), ", but its declared default is ", declared.stringify(),
				". The inspector and saved scenes use the declaration: give the value in inspect() instead.");
	}
}

}

ScriptClass& Runtime::script_class_of(TypeScript& script) {
	if (script.class_ref >= 0) return *script_classes[static_cast<size_t>(script.class_ref)];
	int index;
	if (!free_script_classes.empty()) {
		index = free_script_classes.back();
		free_script_classes.pop_back();
	} else {
		index = static_cast<int>(script_classes.size());
		script_classes.emplace_back();
	}
	script_classes[static_cast<size_t>(index)] = std::make_unique<ScriptClass>();
	script_classes[static_cast<size_t>(index)]->script = &script;
	script.class_ref = index;
	return *script_classes[static_cast<size_t>(index)];
}

v8::MaybeLocal<v8::Module> Runtime::compiled_module(TypeScript& script, String& problem) {
	String path = script.module_path();
	ScriptClass& slot = script_class_of(script);
	if (!slot.module.IsEmpty()) return slot.module.Get(isolate);
	String javascript = script.source;
	// A marked pack's res:// scripts are its own, stripped already; a .ts from elsewhere (user://) is not.
	bool stripped_at_export = path.begins_with("res://") && godot::scripts_stripped_at_export();
	if (script_file_kind(path) == ScriptFileKind::TypeScript && !stripped_at_export && !strip_types(script.source, path, javascript, problem)) return {};
	v8::Local<v8::Module> compiled_local;
	if (!compile_module(javascript, path, problem).ToLocal(&compiled_local)) return {};
	slot.module.Reset(isolate, compiled_local);
	return compiled_local;
}

namespace script_engine {

bool start() {
	return Runtime::get() != nullptr;
}

void frame() {
	Runtime::frame();
}

void finish() {
	Runtime::finish();
}

void shut_down() {
	Runtime::shut_down();
}

bool load_class(TypeScript& script, StringName& base_type, String& error) {
	Runtime* rt = Runtime::existing();
	String path = script.module_path();
	v8::Isolate* isolate = rt->isolate;
	v8::HandleScope scope(isolate);
	v8::Local<v8::Context> local = rt->local_context();
	ScriptClass& slot = rt->script_class_of(script);
	// The module stays: compiled already when this compile was an import's.
	slot.constructor.Reset();
	slot.method_functions.clear();
	slot.method_names.clear();
	slot.accessor_getters.clear();
	slot.accessor_setters.clear();
	bool writes_declarations = godot::Engine::get_singleton()->is_editor_hint() && !script.get_path().is_empty();
	v8::Local<v8::Module> module_local;
	if (!rt->compiled_module(script, error).ToLocal(&module_local)) {
		UtilityFunctions::push_error("TypeScript: ", error);
		if (writes_declarations) godot::put_failed_declarations(path, error);
		return false;
	}
	// A module evaluated already (ahead, or as another's static import) is not evaluated on demand.
	if (!godot::Engine::get_singleton()->is_editor_hint() && module_local->GetStatus() < v8::Module::kEvaluating && !rt->warned_evaluated_on_demand.has(path)) {
		rt->warned_evaluated_on_demand.insert(path);
		PackedStringArray evaluate_at_start = godot::ProjectSettings::get_singleton()->get_setting("typescript/modules/evaluate_at_start", PackedStringArray());
		String problem;
		UtilityFunctions::push_warning("TypeScript: ", evaluated_on_demand_warning(path, evaluate_at_start, godot::module_manifest(problem)));
	}
	v8::Local<v8::Object> exported_namespace;
	if (!rt->evaluate_now(module_local, error).ToLocal(&exported_namespace)) {
		error = path + String(": ") + error;
		UtilityFunctions::push_error("TypeScript: ", error);
		if (writes_declarations) godot::put_failed_declarations(path, error);
		return false;
	}
	v8::Local<v8::Value> exported = exported_namespace->Get(local, v8::String::NewFromUtf8Literal(isolate, "default")).ToLocalChecked();
	if (!exported->IsFunction()) {
		error = path + String(": the script must export a class extending a Godot class as its default export");
		return false;
	}
	v8::Local<v8::Function> class_function = exported.As<v8::Function>();
	v8::Local<v8::Value> prototype_value = class_function->Get(local, v8::String::NewFromUtf8Literal(isolate, "prototype")).ToLocalChecked();
	if (!prototype_value->IsObject()) {
		error = path + String(": the exported class has no prototype object");
		return false;
	}
	v8::Local<v8::Object> prototype = prototype_value.As<v8::Object>();
	int base = rt->native_base_of(prototype);
	if (base < 0) {
		error = path + String(": the exported class does not extend a Godot class");
		UtilityFunctions::push_error("TypeScript: ", error);
		return false;
	}
	base_type = classes[base].name;
	slot.constructor.Reset(isolate, class_function);
	rt->set_script_of_constructor(class_function, &script);
	// The get and set accessors the classes define, from the class down to its engine base.
	v8::Local<v8::Value> current = prototype;
	while (current->IsObject() && rt->native_class_of_prototype(current.As<v8::Object>()) < 0) {
		v8::Local<v8::Object> object = current.As<v8::Object>();
		v8::Local<v8::Array> names = object->GetPropertyNames(local, v8::KeyCollectionMode::kOwnOnly, v8::PropertyFilter::SKIP_SYMBOLS, v8::IndexFilter::kSkipIndices).ToLocalChecked();
		for (uint32_t at = 0; at < names->Length(); ++at) {
			v8::Local<v8::Value> key = names->Get(local, at).ToLocalChecked();
			v8::Local<v8::Value> descriptor_value;
			if (!object->GetOwnPropertyDescriptor(local, key.As<v8::Name>()).ToLocal(&descriptor_value) || !descriptor_value->IsObject()) continue;
			v8::Local<v8::Object> descriptor = descriptor_value.As<v8::Object>();
			if (descriptor->Get(local, v8::String::NewFromUtf8Literal(isolate, "value")).ToLocalChecked()->IsFunction()) continue;
			StringName accessor(string_from_js(isolate, key));
			if (slot.accessor_getters.has(accessor) || slot.accessor_setters.has(accessor)) continue;
			if (descriptor->Get(local, v8::String::NewFromUtf8Literal(isolate, "get")).ToLocalChecked()->IsFunction()) slot.accessor_getters.insert(accessor);
			if (descriptor->Get(local, v8::String::NewFromUtf8Literal(isolate, "set")).ToLocalChecked()->IsFunction()) slot.accessor_setters.insert(accessor);
		}
		current = object->GetPrototypeV2();
	}
	return true;
}

bool declaration_entry(ClassRef script_class, const String& path, String& json, String& error) {
	Runtime* rt = Runtime::existing();
	v8::Isolate* isolate = rt->isolate;
	v8::HandleScope scope(isolate);
	v8::Local<v8::Context> local = rt->local_context();
	v8::TryCatch caught(isolate);
	rt->mark_engine_boundary(caught);
	v8::Local<v8::Value> class_argument = slot_of(rt, script_class).constructor.Get(isolate);
	v8::Local<v8::Value> entry_value;
	v8::Local<v8::String> entry_text;
	if (rt->declaration_entry_function.IsEmpty() || !rt->declaration_entry_function.Get(isolate)->Call(local, v8::Undefined(isolate), 1, &class_argument).ToLocal(&entry_value) || !v8::JSON::Stringify(local, entry_value).ToLocal(&entry_text)) {
		error = path + String(": ") + (caught.HasCaught() ? rt->exception_text(caught) : String("the JS layer has no $declaration_entry"));
		rt->report(caught, path + String(" (declarations)"));
		return false;
	}
	json = string_from_js(isolate, entry_text);
	return true;
}

// Each method's function, found by its name as a call on the object finds it: the nearest on the prototype chain.
bool set_methods(ClassRef script_class, const std::vector<godot::ScriptMethod>& methods, String& error) {
	Runtime* rt = Runtime::existing();
	v8::Isolate* isolate = rt->isolate;
	v8::HandleScope scope(isolate);
	v8::Local<v8::Context> local = rt->local_context();
	ScriptClass& slot = slot_of(rt, script_class);
	v8::Local<v8::Object> prototype = slot.constructor.Get(isolate)->Get(local, v8::String::NewFromUtf8Literal(isolate, "prototype")).ToLocalChecked().As<v8::Object>();
	std::vector<v8::Local<v8::Function>> functions;
	for (const godot::ScriptMethod& method : methods) {
		v8::Local<v8::Value> function;
		if (!prototype->Get(local, string_to_js(isolate, method.name)).ToLocal(&function) || !function->IsFunction()) {
			error = slot.script->module_path() + String(": the method ") + String(method.name) + " is not a function on the class";
			return false;
		}
		functions.push_back(function.As<v8::Function>());
	}
	for (size_t at = 0; at < methods.size(); ++at) {
		slot.method_functions.emplace_back(isolate, functions[at]);
		slot.method_names.push_back(methods[at].name);
	}
	return true;
}

// The script's module and every module it imports statically, transitively, each hashed, and the prelude's the same
// way, since it runs before every module: its declarations entry is current while these files are.
Dictionary module_sources(ClassRef script_class, const String& path) {
	Runtime* rt = Runtime::existing();
	Dictionary sources;
	v8::Isolate* isolate = rt->isolate;
	v8::HandleScope scope(isolate);
	v8::Local<v8::Context> local = rt->local_context();
	auto module_of = [rt, isolate](const Ref<TypeScript>& script) {
		return script.is_valid() && script->class_ref >= 0 && !slot_of(rt, script->class_ref).module.IsEmpty() ? slot_of(rt, script->class_ref).module.Get(isolate) : v8::Local<v8::Module>();
	};
	std::vector<std::pair<String, v8::Local<v8::Module>>> pending{{path, slot_of(rt, script_class).module.Get(isolate)}};
	String prelude = rt->prelude_path();
	if (!prelude.is_empty()) {
		v8::Local<v8::Module> prelude_module = module_of(godot::ResourceLoader::get_singleton()->load(prelude));
		if (!prelude_module.IsEmpty()) pending.emplace_back(prelude, prelude_module);
		else sources[prelude] = godot::FileAccess::get_sha256(prelude);
	}
	while (!pending.empty()) {
		std::pair<String, v8::Local<v8::Module>> at = pending.back();
		pending.pop_back();
		if (sources.has(at.first)) continue;
		sources[at.first] = godot::FileAccess::get_sha256(at.first);
		v8::Local<v8::FixedArray> requests = at.second->GetModuleRequests();
		for (int index = 0; index < requests->Length(); ++index) {
			v8::Local<v8::ModuleRequest> request = requests->Get(local, index).As<v8::ModuleRequest>();
			String specifier = string_from_js(isolate, request->GetSpecifier());
			if (specifier == "godot") continue;
			String imported = rt->resolve_specifier(specifier, at.first).path;
			if (imported.is_empty() || sources.has(imported)) continue;
			v8::Local<v8::Module> imported_module = module_of(godot::ResourceLoader::get_singleton()->load(imported));
			if (imported_module.IsEmpty()) continue;
			pending.emplace_back(imported, imported_module);
		}
	}
	return sources;
}

void release_class(ClassRef script_class) {
	Runtime* rt = Runtime::existing();
	if (rt == nullptr || script_class < 0 || static_cast<size_t>(script_class) >= rt->script_classes.size() || rt->script_classes[static_cast<size_t>(script_class)] == nullptr) return;
	ScriptClass& slot = slot_of(rt, script_class);
	if (!slot.constructor.IsEmpty()) {
		v8::HandleScope scope(rt->isolate);
		slot.constructor.Get(rt->isolate)->DeletePrivate(rt->local_context(), rt->script_key.Get(rt->isolate)).Check();
	}
	rt->script_classes[static_cast<size_t>(script_class)].reset();
	rt->free_script_classes.push_back(script_class);
}

Binding* new_binding(GDExtensionObjectPtr) {
	return new V8Binding();
}

void delete_binding(Binding* binding) {
	delete static_cast<V8Binding*>(binding);
}

bool instantiate(Binding& self, ClassRef script_class) {
	Runtime* rt = Runtime::existing();
	ScriptClass& slot = slot_of(rt, script_class);
	TypeScript* script = slot.script;
	v8::Isolate* isolate = rt->isolate;
	v8::HandleScope scope(isolate);
	v8::TryCatch caught(isolate);
	rt->mark_engine_boundary(caught);
	GDExtensionObjectPtr owner = self.owner;
	// An object made with `new` gets its script inside its native constructor, before its fields are defined.
	bool engine_constructed = rt->constructing_owner != owner;
	v8::Local<v8::Object> object;
	if (!rt->instantiate(slot.constructor.Get(isolate), owner).ToLocal(&object)) {
		rt->report(caught, script->get_path() + String(" (constructing)"));
		return false;
	}
	if (engine_constructed && !script->checked_field_initializers) {
		script->checked_field_initializers = true;
		warn_about_contradicting_initializers(rt, script, object);
	}
	V8Binding* binding = v8_binding(&self);
	if (binding->wrapper.IsEmpty() || !(binding->wrapper == object)) {
		binding->scripted = true;
		rt->attach(binding, object, false);
	} else if (!binding->scripted) {
		binding->scripted = true;
		update_strength(binding);
	}
	if (!script->checked_shadowed_fields && script->native_property_names != nullptr && !script->native_property_names->is_empty()) {
		script->checked_shadowed_fields = true;
		isolate->EnqueueMicrotask(warn_about_shadowed_fields, new ShadowedFieldsCheck{script->get_instance_id(), v8::Global<v8::Object>(isolate, object)});
	}
	return true;
}

CallResult call(Binding& self, ClassRef script_class, int32_t method, const GDExtensionConstVariantPtr* arguments, int32_t count, GDExtensionVariantPtr result) {
	V8Binding& binding = static_cast<V8Binding&>(self);
	if (binding.wrapper.IsEmpty()) return CallResult::NO_METHOD;
	Runtime* rt = Runtime::existing();
	ScriptClass& slot = slot_of(rt, script_class);
	v8::Isolate* isolate = rt->isolate;
	v8::HandleScope scope(isolate);
	v8::Local<v8::Value> values[16];
	std::vector<v8::Local<v8::Value>> many;
	v8::Local<v8::Value>* argv = values;
	if (count > 16) {
		many.resize(static_cast<size_t>(count));
		argv = many.data();
	}
	for (int32_t at = 0; at < count; ++at) argv[at] = to_js(*static_cast<const Variant*>(arguments[at]));
	v8::TryCatch caught(isolate);
	rt->mark_engine_boundary(caught);
	v8::Local<v8::Value> returned;
	if (!slot.method_functions[static_cast<size_t>(method)].Get(isolate)->Call(rt->local_context(), binding.wrapper.Get(isolate), count, argv).ToLocal(&returned)) {
		rt->report(caught, slot.script->get_path() + String(":") + String(slot.method_names[static_cast<size_t>(method)]));
		return CallResult::THREW;
	}
	if (!returned->IsUndefined()) set_result(result, returned);
	return CallResult::OK;
}

bool get(Binding& self, ClassRef script_class, const StringName& name, bool declared, Variant& value) {
	V8Binding& binding = static_cast<V8Binding&>(self);
	if (binding.wrapper.IsEmpty()) return false;
	Runtime* rt = Runtime::existing();
	v8::Isolate* isolate = rt->isolate;
	v8::HandleScope scope(isolate);
	v8::Local<v8::Object> object = binding.wrapper.Get(isolate);
	v8::Local<v8::String> key = rt->property_key(name);
	if (!declared && !object->HasOwnProperty(rt->local_context(), key).FromMaybe(false) && !slot_of(rt, script_class).accessor_getters.has(name)) return false;
	v8::Local<v8::Value> found = object->Get(rt->local_context(), key).ToLocalChecked();
	if (!declared && found->IsFunction()) return false;
	value = to_variant(found);
	return true;
}

bool set(Binding& self, ClassRef script_class, const StringName& name, bool declared, const Variant& value) {
	V8Binding& binding = static_cast<V8Binding&>(self);
	if (binding.wrapper.IsEmpty()) return false;
	Runtime* rt = Runtime::existing();
	v8::Isolate* isolate = rt->isolate;
	v8::HandleScope scope(isolate);
	v8::Local<v8::Object> object = binding.wrapper.Get(isolate);
	v8::Local<v8::String> key = rt->property_key(name);
	if (!declared && !object->HasOwnProperty(rt->local_context(), key).FromMaybe(false) && !slot_of(rt, script_class).accessor_setters.has(name)) return false;
	object->Set(rt->local_context(), key, to_js(value)).Check();
	return true;
}

// GDScript's @onready: the engine calls _ready through the script instance whether or not the script defines it, and
// the onready fields are set just before, in declaration order, base class first.
bool resolve_onready(Binding& self, ClassRef script_class, const StringName& name) {
	V8Binding& binding = static_cast<V8Binding&>(self);
	if (binding.wrapper.IsEmpty()) return false;
	Runtime* rt = Runtime::existing();
	ScriptClass& slot = slot_of(rt, script_class);
	v8::Isolate* isolate = rt->isolate;
	v8::HandleScope scope(isolate);
	v8::Local<v8::Context> local = rt->local_context();
	v8::Local<v8::Object> object = binding.wrapper.Get(isolate);
	v8::TryCatch caught(isolate);
	rt->mark_engine_boundary(caught);
	v8::Local<v8::Value> arguments[3] = {object, slot.constructor.Get(isolate), string_to_js(isolate, name)};
	v8::Local<v8::Value> node;
	if (!rt->resolve_onready_function.Get(isolate)->Call(local, v8::Undefined(isolate), 3, arguments).ToLocal(&node)) {
		rt->report(caught, slot.script->get_path() + String(": onready ") + String(name));
		return false;
	}
	object->Set(local, rt->property_key(name), node).Check();
	return true;
}

void set_wrapper_strength(Binding& self, bool strong) {
	V8Binding& binding = static_cast<V8Binding&>(self);
	if (binding.wrapper.IsEmpty()) return;
	if (strong)
		binding.wrapper.ClearWeak();
	else
		binding.wrapper.SetWeak(&binding, weak_first_pass, v8::WeakCallbackType::kParameter);
}

void forget_wrapper(Binding& self) {
	Runtime* rt = Runtime::existing();
	if (rt == nullptr) return;
	V8Binding& binding = static_cast<V8Binding&>(self);
	v8::HandleScope scope(rt->isolate);
	if (!binding.wrapper.IsEmpty()) binding.wrapper.Get(rt->isolate)->SetAlignedPointerInInternalField(0, nullptr);
	for (v8::Global<v8::Object>& old : binding.replaced)
		if (!old.IsEmpty()) old.Get(rt->isolate)->SetAlignedPointerInInternalField(0, nullptr);
	binding.wrapper.Reset();
	binding.replaced.clear();
	binding.wrapped = false;
}

void add_engine_statistics(Dictionary& statistics, bool drain) {
	Runtime::existing()->add_engine_statistics(statistics, drain);
}

// V8's public call for a full collection: it collects until a pass frees nothing and runs the second-pass weak
// callbacks before returning, so a collected wrapper's object is already queued for release.
bool collect_garbage() {
	Runtime::existing()->isolate->LowMemoryNotification();
	return true;
}

}

}
