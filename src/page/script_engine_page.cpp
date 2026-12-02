// The script engine's operations (src/shared/script_engine.h) on the page: each one EM_JS call into
// globalThis.typescriptPage (src/page/js/page.js). EM_JS signatures take only numbers and pointers.
#include <emscripten.h>

#include <cstdlib>
#include <string>
#include <vector>

#include <godot_cpp/variant/utility_functions.hpp>

#include "language.h"
#include "page.h"
#include "page_classes.h"
#include "script_engine.h"

using godot::String;
using godot::StringName;
using godot::UtilityFunctions;
using godot::Variant;

EM_JS(void, typescript_page_set_wrapper_strength, (int32_t handle, int32_t strong), { globalThis.typescriptPage.setWrapperStrength(handle, strong); });
EM_JS(void, typescript_page_adopt_constructing, (int32_t handle, int32_t strong), { globalThis.typescriptPage.adoptConstructing(handle, strong); });
EM_JS(void, typescript_page_learn_name, (int32_t id, int32_t length), { globalThis.typescriptPage.learnName(id, length); });
EM_JS(int32_t, typescript_page_invoke, (int32_t id, int32_t count), { return globalThis.typescriptPage.invoke(id, count); });
EM_JS(void, typescript_page_release_function, (int32_t id), { globalThis.typescriptPage.releaseFunction(id); });
EM_JS(int32_t, typescript_page_take_collected, (), { return globalThis.typescriptPage.takeCollected(); });
EM_JS(void, typescript_page_throw_error, (int32_t kind, int32_t length), { globalThis.typescriptPage.throwError(kind, length); });
// 0 installed; 1 godot.js is from another generator run; 2 the page has no typescript/page.js.
EM_JS(int32_t, typescript_page_install, (const int32_t* exported, int32_t count, const int32_t* typed, int32_t typed_count, int32_t* areas, double hash), {
	const page = globalThis.typescriptPage;
	if (page === undefined) return 2;
	const functions = [];
	for (let at = 0; at < count; at++) functions.push(wasmTable.get(HEAP32[(exported >> 2) + at]));
	const typedFunctions = [];
	for (let at = 0; at < typed_count; at++) {
		const entry = HEAP32[(typed >> 2) + at];
		typedFunctions.push(entry === 0 ? null : wasmTable.get(entry));
	}
	return page.install(functions, typedFunctions, () => HEAPU8.buffer, areas, hash);
});
EM_JS(int32_t, typescript_page_load_class, (int32_t length), { return globalThis.typescriptPage.loadClass(length); });
EM_JS(void, typescript_page_release_class, (int32_t ref), { globalThis.typescriptPage.releaseClass(ref); });
EM_JS(int32_t, typescript_page_declaration_entry, (int32_t ref), { return globalThis.typescriptPage.declarationEntry(ref); });
EM_JS(int32_t, typescript_page_set_methods, (int32_t ref, int32_t count), { return globalThis.typescriptPage.setMethods(ref, count); });
EM_JS(int32_t, typescript_page_instantiate, (int32_t ref, int32_t handle), { return globalThis.typescriptPage.instantiate(ref, handle); });
EM_JS(int32_t, typescript_page_call, (int32_t handle, int32_t ref, int32_t method, int32_t count), { return globalThis.typescriptPage.call(handle, ref, method, count); });
EM_JS(int32_t, typescript_page_get, (int32_t handle, int32_t ref, int32_t name, int32_t declared), { return globalThis.typescriptPage.get(handle, ref, name, declared); });
EM_JS(int32_t, typescript_page_settable, (int32_t handle, int32_t ref, int32_t name), { return globalThis.typescriptPage.settable(handle, ref, name); });
EM_JS(int32_t, typescript_page_set, (int32_t handle, int32_t name), { return globalThis.typescriptPage.set(handle, name); });
EM_JS(int32_t, typescript_page_resolve_onready, (int32_t handle, int32_t ref, int32_t name), { return globalThis.typescriptPage.resolveOnready(handle, ref, name); });
EM_JS(void, typescript_page_report_rejections, (), { globalThis.typescriptPage.reportRejections(); });
EM_JS(void, typescript_page_engine_statistics, (double callables), { globalThis.typescriptPage.engineStatistics(callables); });
EM_JS(int32_t, typescript_page_collect_garbage, (), { return globalThis.typescriptPage.collectGarbage(); });

namespace jsb::page {

std::vector<int32_t> exported_functions();

namespace {

bool installed = false;
bool shut = false;
std::vector<godot::TypeScript*>* scripts_by_class = nullptr;

void forget_class(int32_t script_class) {
	if (scripts_by_class != nullptr && script_class >= 0 && script_class < static_cast<int32_t>(scripts_by_class->size())) (*scripts_by_class)[static_cast<size_t>(script_class)] = nullptr;
}

}

godot::Object* script_of_class(int32_t script_class) {
	if (scripts_by_class == nullptr || script_class < 0 || script_class >= static_cast<int32_t>(scripts_by_class->size())) return nullptr;
	return (*scripts_by_class)[static_cast<size_t>(script_class)];
}

// At the scene level: the page's exports and areas to page.js, whose godot module must come from the same generator
// run as this side module.
void install() {
	start_bindings();
	start_classes();
	scripts_by_class = new std::vector<godot::TypeScript*>();
	std::vector<int32_t> exported = exported_functions();
	std::vector<int32_t> typed = typed_exports();
	double hash = static_cast<double>(std::strtoul(std::string(generator_hash, 8).c_str(), nullptr, 16));
	int32_t status = typescript_page_install(exported.data(), static_cast<int32_t>(exported.size()), typed.data(), static_cast<int32_t>(typed.size()), area_table(), hash);
	if (status == 1) UtilityFunctions::push_error("typescript: bin/web/godot.js does not match the side module: install the extension's web files from one release");
	else if (status == 2) UtilityFunctions::push_error("typescript: the page has no typescript/page.js: export the project with the extension's web files installed");
	installed = status == 0;
	script_engine::running = installed;
}

}

namespace jsb::script_engine {

using page::PageBinding;
using page::PageSlot;
using page::Reader;
using page::Writer;

bool start() {
	return page::installed && !page::shut;
}

// The browser runs promise jobs after the frame; what the frame takes is the collected wrappers.
void frame() {
	if (!started()) return;
	page::take_collected();
	typescript_page_report_rejections();
}

void finish() {
	if (started()) typescript_page_report_rejections();
}

void shut_down() {
	if (started()) shut_down_bindings();
	page::shut = true;
	running = false;
	free_bindings();
	page::release_all_held_callables();
}

bool load_class(godot::TypeScript& script, StringName& base_type, String& error) {
	int32_t length = page::put_text_at_start(script.module_path());
	int32_t script_class = typescript_page_load_class(length);
	if (script_class < 0) {
		error = page::text_at(0, page::side_results()[0]);
		if (page::side_results()[1] != 0) UtilityFunctions::push_error("TypeScript: ", error);
		return false;
	}
	base_type = StringName(page::classes[page::side_results()[0]].name);
	if (script.class_ref >= 0 && script.class_ref != script_class) release_class(script.class_ref);
	script.class_ref = script_class;
	if (page::scripts_by_class->size() <= static_cast<size_t>(script_class)) page::scripts_by_class->resize(static_cast<size_t>(script_class) + 1, nullptr);
	(*page::scripts_by_class)[static_cast<size_t>(script_class)] = &script;
	return true;
}

bool declaration_entry(ClassRef script_class, const String& path, String& json, String& error) {
	int32_t length = typescript_page_declaration_entry(script_class);
	if (length < 0) {
		error = path + String(": its declarations entry threw");
		return false;
	}
	json = page::text_at(0, length);
	return true;
}

bool set_methods(ClassRef script_class, const std::vector<godot::ScriptMethod>& methods, String& error) {
	{
		Writer writer;
		for (const godot::ScriptMethod& method : methods) writer.put_text(Variant::STRING, String(method.name));
	}
	int32_t failed = typescript_page_set_methods(script_class, static_cast<int32_t>(methods.size()));
	if (failed < 0) return true;
	godot::Object* script = page::script_of_class(script_class);
	String path = script == nullptr ? String() : static_cast<godot::TypeScript*>(script)->module_path();
	error = path + String(": the method ") + String(methods[static_cast<size_t>(failed)].name) + " is not a function on the class";
	return false;
}

godot::Dictionary module_sources(ClassRef, const String&) {
	return godot::Dictionary();
}

void release_class(ClassRef script_class) {
	if (!started() || script_class < 0) return;
	typescript_page_release_class(script_class);
	page::forget_class(script_class);
}

bool instantiate(Binding& self, ClassRef script_class) {
	// set_script during a JavaScript `new`: the object being constructed is the instance.
	if (page::constructing_owner == self.owner) {
		self.scripted = true;
		update_strength(&self);
		return true;
	}
	PageBinding* binding = page::page_binding(&self);
	PageSlot* slot = page::slot_at(binding->handle);
	slot->live_wrappers += 1;
	slot->strong = true;
	int32_t constructed = typescript_page_instantiate(script_class, binding->handle);
	if (constructed < 0) {
		slot->live_wrappers -= 1;
		return false;
	}
	self.scripted = constructed == 1;
	adopt_wrapper(binding, false, false);
	return constructed == 1;
}

CallResult call(Binding& self, ClassRef script_class, int32_t method, const GDExtensionConstVariantPtr* arguments, int32_t count, GDExtensionVariantPtr result) {
	{
		Writer writer;
		for (int32_t at = 0; at < count; ++at) writer.write(*static_cast<const Variant*>(arguments[at]));
	}
	int32_t status = typescript_page_call(page::page_binding(&self)->handle, script_class, method, count);
	if (status == -1) return CallResult::NO_METHOD;
	if (status == -2) return CallResult::THREW;
	if (status == 1) {
		Reader reader;
		*static_cast<Variant*>(result) = reader.read();
	}
	return CallResult::OK;
}

bool get(Binding& self, ClassRef script_class, const StringName& name, bool declared, Variant& value) {
	int32_t id = page::intern(name);
	if (typescript_page_get(page::page_binding(&self)->handle, script_class, id, declared ? 1 : 0) != 1) return false;
	Reader reader;
	value = reader.read();
	return true;
}

// An undeclared name is asked about before the value is written: writing an object takes a reference for its wrapper,
// which a value the script does not take (a metadata/ key, say) would keep.
bool set(Binding& self, ClassRef script_class, const StringName& name, bool declared, const Variant& value) {
	int32_t id = page::intern(name);
	int32_t handle = page::page_binding(&self)->handle;
	if (!declared && typescript_page_settable(handle, script_class, id) != 1) return false;
	{
		Writer writer;
		writer.write(value);
	}
	return typescript_page_set(handle, id) == 1;
}

bool resolve_onready(Binding& self, ClassRef script_class, const StringName& name) {
	int32_t id = page::intern(name);
	return typescript_page_resolve_onready(page::page_binding(&self)->handle, script_class, id) == 1;
}

// No "collections": a page is told nothing about the browser's collections; "heap" where the browser reports it
// (performance.memory: Chrome).
void add_engine_statistics(godot::Dictionary& statistics, bool) {
	typescript_page_engine_statistics(static_cast<double>(page::page_function_count()));
	const double* reported = page::values_area();
	statistics["engine"] = "browser";
	statistics["function_callables"] = static_cast<int64_t>(reported[0]);
	if (reported[1] >= 0) {
		godot::Dictionary heap;
		heap["used"] = static_cast<int64_t>(reported[1]);
		heap["total"] = static_cast<int64_t>(reported[2]);
		heap["limit"] = static_cast<int64_t>(reported[3]);
		statistics["heap"] = heap;
	}
}

// The page's globalThis.gc, which a browser exposes only when started with --js-flags=--expose-gc (the test
// harness): the collected wrappers reach the page's FinalizationRegistry after the frame, so a check waits a frame.
bool collect_garbage() {
	return typescript_page_collect_garbage() != 0;
}

}
