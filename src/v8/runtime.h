#pragma once

#include <deque>
#include <memory>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#include <godot_cpp/classes/ref_counted.hpp>
#include <godot_cpp/templates/hash_map.hpp>
#include <godot_cpp/templates/hash_set.hpp>

#include "bindings.h"
#include "marshal.h"
#include "script_files.h"
#include "type_stripper.h"

namespace godot {
class TypeScript;
}

namespace jsb {

class Inspector;
class WakingPlatform;

// The shared Binding with V8's wrapper. A script instance attached to an object already wrapped makes the script's
// object the wrapper; the old one, which may still be reachable, is kept in `replaced` so freeing the object clears
// its internal field too.
struct V8Binding : Binding {
	v8::Global<v8::Object> wrapper;
	std::vector<v8::Global<v8::Object>> replaced;
};

inline V8Binding* v8_binding(Binding* binding) {
	return static_cast<V8Binding*>(binding);
}

// A script's slot (script_engine::ClassRef): its module, once compiled (an import compiles it before the script's own
// compile), and, after load_class, its class, the class's accessors and its declared methods' functions.
struct ScriptClass {
	godot::TypeScript* script = nullptr;
	v8::Global<v8::Module> module;
	v8::Global<v8::Function> constructor;
	std::vector<v8::Global<v8::Function>> method_functions; // indexed like the declarations' methods
	std::vector<godot::StringName> method_names;
	// The get and set accessors the script classes define, so the engine's `get` and `set` reach them as they reach
	// GDScript's properties with a getter or setter. They live on a prototype, so the own-property check that finds
	// fields misses them.
	godot::HashSet<godot::StringName> accessor_getters;
	godot::HashSet<godot::StringName> accessor_setters;
};

struct GarbageCollection {
	int type = 0;
	int64_t start_usec = 0;
	int64_t duration_usec = 0;
};

struct GarbageCollectionTotals {
	int64_t count = 0;
	int64_t total_usec = 0;
	int64_t max_usec = 0;
};

struct ClassState {
	v8::Global<v8::FunctionTemplate> template_;
	v8::Global<v8::ObjectTemplate> instance_template;
	v8::Global<v8::Function> constructor;
	bool installed = false;
	void* tag = nullptr;
	godot::StringName name;
};

class Runtime {
public:
	static Runtime* get();
	// The runtime once started and until it shuts down, else null. Inline: the engine's every call into a script
	// asks for it.
	static Runtime* existing() { return running; }
	static inline Runtime* running = nullptr;
	static void shut_down();
	static void frame();
	// The last checkpoint, at quit (TypeScriptLanguage::_finish, after the scene tree is deleted), so callbacks
	// queued while the tree finalized still run.
	static void finish();
	// Returns the main-thread runtime (src/shared/threads.h), or logs an error and returns null on any other thread.
	static Runtime* on_owning_thread();
	// Returns libplatform's unwrapped default platform (required by PumpMessageLoop and NotifyIsolateShutdown), or null
	// before startup.
	static v8::Platform* current_platform();
	// Shared across the main isolate and all worker isolates so transferred ArrayBuffer backing stores move zero-copy.
	static v8::ArrayBuffer::Allocator* current_allocator();
	// Wrapper platform passed to V8::InitializePlatform (src/v8/waking_platform.h) so V8 foreground tasks wake workers.
	static WakingPlatform* waking_platform();

	v8::Isolate* isolate = nullptr;
	v8::Global<v8::Context> context;
	v8::Global<v8::Object> namespace_object;
	v8::Global<v8::Object> classes_object;
	v8::Global<v8::Object> installers;
	v8::Global<v8::Private> class_key;
	v8::Global<v8::Private> script_key;
	// The key of every object's slot for its editable (src/js/edit.js), given to the layer as G.$editable.
	v8::Global<v8::Symbol> editable_key;
	v8::Global<v8::Float64Array> scratch_array;
	double* scratch_data = nullptr;
	std::vector<ClassState> classes;
	godot::HashMap<godot::StringName, int> class_by_name;
	std::vector<std::unique_ptr<MethodData>> method_data;
	std::unordered_map<std::string, godot::Ref<godot::RefCounted>> loaded_scripts;
	std::unordered_multimap<int, std::pair<v8::Global<v8::Module>, godot::String>> module_paths;
	std::vector<v8::Global<v8::String>> godot_export_names;
	v8::Global<v8::Module> godot_module;
	v8::Global<v8::Function> namespace_after;
	// src/js/script.js's $declaration_entry(class) (src/js/declarations.js) and resolveOnready(object, class, name).
	v8::Global<v8::Function> declaration_entry_function;
	v8::Global<v8::Function> resolve_onready_function;
	v8::Global<v8::UnboundScript> layer_script;
	godot::String layer_code_cache_to_write;
	int layer_code_cache_frames_left = 0;
	std::vector<std::pair<v8::Global<v8::Promise>, v8::Global<v8::Value>>> unhandled_rejections;
	v8::Global<v8::Function> value_constructors[godot::Variant::VARIANT_MAX];
	std::unordered_map<int, std::pair<v8::Global<v8::Object>, godot::Variant::Type>> value_prototypes;
	GDExtensionObjectPtr pending_owner = nullptr;
	GDExtensionObjectPtr constructing_owner = nullptr;
	v8::Global<v8::Object> constructing_object;
	const MethodData* init_ref_method = nullptr;
	const MethodData* set_script_method = nullptr;
	const MethodData* notification_method = nullptr;
	Inspector* inspector = nullptr;
	std::unique_ptr<TypeStripper> type_stripper;
	std::vector<std::pair<int, int64_t>> collections_started;
	std::vector<GarbageCollection> collections;
	GarbageCollectionTotals collection_totals[5];
	std::vector<std::unique_ptr<ScriptClass>> script_classes; // indexed by ClassRef; null: free
	std::vector<int> free_script_classes;
	struct StrippedWorkerModule {
		godot::String source_sha256;
		godot::String stripped;
	};
	godot::HashMap<godot::String, StrippedWorkerModule> stripped_worker_modules; // by res:// path
	// Paths whose module a run evaluated when Godot first needed it, warned about once each.
	godot::HashSet<godot::String> warned_evaluated_on_demand;
	// Internalized keys for the property names the engine reads and writes on scripted objects. Eternal handles live
	// as long as the isolate.
	godot::HashMap<godot::StringName, v8::Eternal<v8::String>> property_keys;

	v8::Local<v8::Context> local_context() const { return context.Get(isolate); }
	v8::Local<v8::String> property_key(const godot::StringName& name);
	v8::Local<v8::Function> ensure_class(int index);
	int class_index_of_name(const godot::StringName& name) const;
	int class_index_of(GDExtensionObjectPtr owner) const;
	v8::Local<v8::Value> wrap(GDExtensionObjectPtr owner, bool owns_reference);
	void attach(V8Binding* binding, v8::Local<v8::Object> object, bool owns_reference);
	void add_engine_statistics(godot::Dictionary& statistics, bool drain);
	// The script's slot, made on first ask.
	ScriptClass& script_class_of(godot::TypeScript& script);
	// The script's module, compiled (and stripped, for a .ts, unless an export stripped it) on first ask and kept in its
	// slot.
	v8::MaybeLocal<v8::Module> compiled_module(godot::TypeScript& script, godot::String& problem);

	godot::String exception_text(v8::TryCatch& caught) const;
	void report(v8::TryCatch& caught, const godot::String& where) const;
	void mark_engine_boundary(v8::TryCatch& caught) const {
		if (inspector != nullptr) caught.SetVerbose(true);
	}
	godot::String value_text(v8::Local<v8::Value> value) const;
	void forget_rejection(v8::Local<v8::Promise> promise);
	// resolve_import (src/shared/script_files.h) with the current module settings.
	ImportResolution resolve_specifier(const godot::String& specifier, const godot::String& referrer) const;
	// typescript/prelude's path, resolved as an import from res://; empty with no prelude.
	godot::String prelude_path() const;
	godot::String path_of_module(v8::Local<v8::Module> module) const;
	v8::Local<v8::Module> godot_module_local();
	void write_layer_code_cache();
	bool strip_types(const godot::String& source, const godot::String& path, StripMode mode, godot::String& stripped, godot::String& error);
	// Caches StripOnly output by res:// path and source SHA-256 so repeated `new Worker` calls in editor/dev runs do not
	// re-strip unchanged import closures on the main thread.
	bool strip_worker_module(const godot::String& source, const godot::String& path, godot::String& stripped, godot::String& error);
	// error is "<path>:<line>:<column>: SyntaxError: ..." for a file V8 cannot parse.
	v8::MaybeLocal<v8::Module> compile_module(const godot::String& source, const godot::String& path, godot::String& error);
	v8::MaybeLocal<v8::Module> module_at(const godot::String& path, godot::String& error);
	v8::MaybeLocal<v8::Object> evaluate_now(v8::Local<v8::Module> module, godot::String& error);
	int native_base_of(v8::Local<v8::Object> prototype) const;
	int native_class_of_prototype(v8::Local<v8::Object> object) const;
	void* script_of_constructor(v8::Local<v8::Value> constructor) const;
	void* script_from_loaded_modules(v8::Local<v8::Value> constructor);
	void set_script_of_constructor(v8::Local<v8::Function> constructor, void* script) const;
	v8::MaybeLocal<v8::Object> instantiate(v8::Local<v8::Function> constructor, GDExtensionObjectPtr owner);

private:
	Runtime();
	void build_classes();
	void install_layer();
	void run_prelude();
	void evaluate_at_start();
	void start_inspector_if_requested(v8::Local<v8::Context> inspected_context);
	void report_unhandled_rejections();
};

// A weak wrapper's first-pass callback: the wrapper is gone; a RefCounted's reference is queued for release.
void weak_first_pass(const v8::WeakCallbackInfo<V8Binding>& info);

v8::Local<v8::String> string_to_js(v8::Isolate* isolate, const godot::String& value);
godot::String string_from_js(v8::Isolate* isolate, v8::Local<v8::Value> value);
godot::Callable callable_from_function(v8::Local<v8::Function> function);
int64_t function_callable_count();

}
