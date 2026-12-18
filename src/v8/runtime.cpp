#include "runtime.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <libplatform/libplatform.h>

#include <godot_cpp/classes/class_db_singleton.hpp>
#include <godot_cpp/classes/dir_access.hpp>
#include <godot_cpp/classes/engine.hpp>
#include <godot_cpp/classes/engine_debugger.hpp>
#include <godot_cpp/classes/file_access.hpp>
#include <godot_cpp/classes/os.hpp>
#include <godot_cpp/classes/project_settings.hpp>
#include <godot_cpp/classes/resource_loader.hpp>
#include <godot_cpp/classes/time.hpp>

#include "declarations.h"
#include "inspector.h"
#include "language.h"
#include "placeholders.h"
#include "script_engine.h"
#include "threads.h"
#include "waking_platform.h"
#include "worker_runtime.h"
#include <godot_cpp/core/memory.hpp>
#include <godot_cpp/variant/utility_functions.hpp>

using godot::String;
using godot::StringName;
using godot::Variant;

namespace jsb {

namespace {

// Intentionally leaked: V8 is never disposed, and its background threads call platform methods past static destruction.
WakingPlatform* platform = nullptr;
v8::ArrayBuffer::Allocator* allocator = nullptr;
Runtime* instance = nullptr;
bool shut = false;
// Eternal handles are never freed, so names past this many (made at run time, say) get a key each call instead.
constexpr uint32_t PROPERTY_KEYS_KEPT = 16384;
constexpr int64_t DEFAULT_YOUNG_GENERATION_MB = 8;
constexpr const char* V8_FLAGS_ARGUMENT = "--v8-flags=";
constexpr const char* LAYER_CODE_CACHE_PREFIX = "layer-";
constexpr int LAYER_CODE_CACHE_DELAY_FRAMES = 30;
constexpr int LAYER_CODE_CACHES_KEPT = 3;
constexpr uint64_t LAYER_CODE_CACHE_STALE_TEMPORARY_SECONDS = 60;
// Every flag string given to V8, in order. The layer's code cache is only valid for the same flags.
std::string applied_v8_flags;

void set_v8_flags(const String& flags) {
	if (flags.strip_edges().is_empty()) return;
	godot::CharString text = flags.utf8();
	applied_v8_flags += std::string(" ") + text.get_data();
	v8::V8::SetFlagsFromString(text.get_data(), static_cast<size_t>(text.length()));
}

bool is_code_cache_enabled() {
	return godot::ProjectSettings::get_singleton()->get_setting("typescript/v8/code_cache", true);
}

void set_configured_v8_flags() {
	// Release builds of V8 skip the checksum, and a damaged code cache that passes the header checks aborts the process.
	if (is_code_cache_enabled()) set_v8_flags("--verify-snapshot-checksum");
	godot::ProjectSettings* settings = godot::ProjectSettings::get_singleton();
	int64_t young_generation_mb = settings->get_setting("typescript/v8/young_generation_mb", DEFAULT_YOUNG_GENERATION_MB);
	if (young_generation_mb > 0) {
		String size = String::num_int64(young_generation_mb);
		set_v8_flags("--min-semi-space-size=" + size + " --max-semi-space-size=" + size);
	}
	set_v8_flags(settings->get_setting("typescript/v8/flags", String()));
	godot::OS* os = godot::OS::get_singleton();
	for (const String& argument : os->get_cmdline_user_args()) {
		if (!argument.begins_with(V8_FLAGS_ARGUMENT)) continue;
		if (os->is_debug_build()) set_v8_flags(argument.trim_prefix(V8_FLAGS_ARGUMENT));
		else godot::UtilityFunctions::push_warning("TypeScript: ", V8_FLAGS_ARGUMENT, " is ignored in a release build; the project setting typescript/v8/flags applies in every build");
	}
}

// V8 checks its own version and flags in a code cache, and only the length of the source, so the name holds a hash
// of everything the cache depends on and a stale file is never read.
String layer_code_cache_path() {
	if (!is_code_cache_enabled()) return String();
	godot::OS* os = godot::OS::get_singleton();
	String directory = os->get_cache_dir();
	// A desktop's cache directory is shared by every program. Android's and iOS's is the app's own.
	bool is_app_cache = os->has_feature("android") || os->has_feature("ios");
	if (directory.is_empty()) directory = "user://v8_cache";
	else directory = (is_app_cache ? directory : directory.path_join(os->get_user_data_dir().get_file())).path_join("v8");
	String godot_version = godot::Engine::get_singleton()->get_version_info()["string"];
	String key = String(layer_source_hash) + " " + godot_version + " " + v8::V8::GetVersion() + applied_v8_flags.c_str();
	return directory.path_join(LAYER_CODE_CACHE_PREFIX + key.sha256_text().left(16) + ".bin");
}

// Keeps the newest few caches, so processes with different flags or builds do not rewrite the cache in turn, and
// leaves another process's temporary file alone unless it is too old to be a write in progress.
void remove_old_layer_code_caches(const String& directory) {
	uint64_t now = static_cast<uint64_t>(godot::Time::get_singleton()->get_unix_time_from_system());
	std::vector<std::pair<uint64_t, String>> caches;
	for (const String& name : godot::DirAccess::get_files_at(directory)) {
		if (!name.begins_with(LAYER_CODE_CACHE_PREFIX)) continue;
		String file = directory.path_join(name);
		uint64_t modified = godot::FileAccess::get_modified_time(file);
		if (name.ends_with(".bin")) caches.emplace_back(modified, file);
		else if (name.ends_with(".tmp") && modified + LAYER_CODE_CACHE_STALE_TEMPORARY_SECONDS < now) godot::DirAccess::remove_absolute(file);
	}
	std::sort(caches.begin(), caches.end(), [](const auto& a, const auto& b) { return a.first > b.first; });
	for (size_t at = LAYER_CODE_CACHES_KEPT; at < caches.size(); ++at) godot::DirAccess::remove_absolute(caches[at].second);
}

String text_or_empty(v8::Isolate* isolate, v8::Local<v8::Value> value) {
	return value.IsEmpty() || value->IsNullOrUndefined() ? String() : string_from_js(isolate, value);
}

std::vector<godot::TypeScriptStackLevel> stack_levels_from_trace(v8::Isolate* isolate, v8::Local<v8::StackTrace> trace) {
	std::vector<godot::TypeScriptStackLevel> levels;
	for (int at = 0; at < trace->GetFrameCount(); ++at) {
		v8::Local<v8::StackFrame> frame = trace->GetFrame(isolate, at);
		godot::TypeScriptStackLevel level;
		level.source = text_or_empty(isolate, frame->GetScriptName());
		level.line = frame->GetLineNumber();
		level.function = text_or_empty(isolate, frame->GetFunctionName());
		levels.push_back(level);
	}
	return levels;
}

std::vector<godot::TypeScriptStackLevel> stack_levels_from_message(v8::Isolate* isolate, v8::Local<v8::Context> context, v8::Local<v8::Message> message) {
	if (message.IsEmpty()) return {};
	v8::Local<v8::StackTrace> trace = message->GetStackTrace();
	if (!trace.IsEmpty() && trace->GetFrameCount() > 0) return stack_levels_from_trace(isolate, trace);
	godot::TypeScriptStackLevel level;
	level.source = text_or_empty(isolate, message->GetScriptResourceName());
	level.line = message->GetLineNumber(context).FromMaybe(0);
	return {level};
}

void weak_second_pass(const v8::WeakCallbackInfo<V8Binding>& info) {
	Runtime* runtime = Runtime::existing();
	V8Binding* binding = info.GetParameter();
	// No reference to release: detach_bindings released it, or the wrapper was made after that and took none.
	if (runtime == nullptr || bindings_shutting_down() || !binding->holds_reference) return;
	// JS may have wrapped the object again between the passes: the new wrapper holds a reference of its own.
	if (binding->wrapper.IsEmpty()) binding->holds_reference = false;
	queue_release(binding->owner);
}

}

void weak_first_pass(const v8::WeakCallbackInfo<V8Binding>& info) {
	V8Binding* binding = info.GetParameter();
	binding->wrapper.Reset();
	binding->wrapped = false;
	binding->weak = false;
	if (binding->ref_counted) info.SetSecondPassCallback(weak_second_pass);
}

namespace {

template <typename T>
struct StringCache {
	struct Entry {
		v8::Global<v8::String> key;
		T value;
	};
	using Generation = std::unordered_map<int, std::deque<Entry>>;
	Generation buckets;
	// A generated marshaller binds a cached value by reference for its whole call, and the call can run JS that
	// fills the cache again. Full generations and converted non-strings stay alive until Runtime::frame.
	std::vector<Generation> retired;
	std::deque<T> converted;
	size_t size = 0;

	const T& get(v8::Isolate* isolate, v8::Local<v8::String> text) {
		int hash = text->GetIdentityHash();
		auto found = buckets.find(hash);
		if (found != buckets.end()) {
			for (Entry& entry : found->second)
				if (entry.key == text) return entry.value;
			for (Entry& entry : found->second)
				if (entry.key.Get(isolate)->StringEquals(text)) return entry.value;
		}
		if (size >= 16384) {
			retired.push_back(std::move(buckets));
			buckets.clear();
			size = 0;
		}
		std::deque<Entry>& bucket = buckets[hash];
		bucket.push_back(Entry{v8::Global<v8::String>(isolate, text), T(string_from_js(isolate, text))});
		size += 1;
		return bucket.back().value;
	}

	const T& keep(T value) {
		converted.push_back(std::move(value));
		return converted.back();
	}

	void free_retired() {
		retired.clear();
		converted.clear();
	}
};

StringCache<String>* string_cache = nullptr;
StringCache<StringName>* string_name_cache = nullptr;
StringCache<godot::NodePath>* node_path_cache = nullptr;

struct NameVariant {
	godot::Variant value;
	explicit NameVariant(const String& text) : value(StringName(text)) {}
};

StringCache<NameVariant>* name_variant_cache = nullptr;

void free_retired_names() {
	string_cache->free_retired();
	string_name_cache->free_retired();
	node_path_cache->free_retired();
	name_variant_cache->free_retired();
}

void promise_rejected(v8::PromiseRejectMessage message) {
	Runtime* runtime = Runtime::existing();
	if (runtime == nullptr) return;
	v8::Local<v8::Promise> promise = message.GetPromise();
	auto& pending = runtime->unhandled_rejections;
	if (message.GetEvent() == v8::kPromiseRejectWithNoHandler) {
		pending.emplace_back(v8::Global<v8::Promise>(runtime->isolate, promise), v8::Global<v8::Value>(runtime->isolate, message.GetValue()));
		return;
	}
	if (message.GetEvent() == v8::kPromiseHandlerAddedAfterReject) {
		for (size_t at = 0; at < pending.size(); ++at) {
			if (pending[at].first == promise) {
				pending.erase(pending.begin() + static_cast<std::ptrdiff_t>(at));
				return;
			}
		}
	}
}

void construct_callback(const v8::FunctionCallbackInfo<v8::Value>& info);
void default_resource(const v8::FunctionCallbackInfo<v8::Value>& info);
void module_manifest(const v8::FunctionCallbackInfo<v8::Value>& info);
void add_pack_modules(const v8::FunctionCallbackInfo<v8::Value>& info);
void free_callback(const v8::FunctionCallbackInfo<v8::Value>& info);
void lazy_class(v8::Local<v8::Name>, const v8::PropertyCallbackInfo<v8::Value>& info);
void lazy_singleton(v8::Local<v8::Name>, const v8::PropertyCallbackInfo<v8::Value>& info);
v8::MaybeLocal<v8::Module> resolve_import(v8::Local<v8::Context> context, v8::Local<v8::String> specifier, v8::Local<v8::FixedArray> attributes, v8::Local<v8::Module> referrer);
v8::MaybeLocal<v8::Value> godot_module_steps(v8::Local<v8::Context> context, v8::Local<v8::Module> module);
v8::MaybeLocal<v8::Promise> import_dynamically(v8::Local<v8::Context> context, v8::Local<v8::Data> options, v8::Local<v8::Value> resource_name, v8::Local<v8::String> specifier, v8::Local<v8::FixedArray> attributes);
void initialize_import_meta(v8::Local<v8::Context> context, v8::Local<v8::Module> module, v8::Local<v8::Object> meta);

}

v8::Local<v8::String> string_to_js(v8::Isolate* isolate, const String& value) {
	godot::CharString text = value.utf8();
	return v8::String::NewFromUtf8(isolate, text.get_data(), v8::NewStringType::kNormal, text.length()).ToLocalChecked();
}

String string_from_js(v8::Isolate* isolate, v8::Local<v8::Value> value) {
	v8::String::Utf8Value text(isolate, value);
	return String::utf8(*text, text.length());
}

double* scratch() {
	return instance->scratch_data;
}

void throw_type_error(v8::Isolate* isolate, const char* message) {
	isolate->ThrowException(v8::Exception::TypeError(v8::String::NewFromUtf8(isolate, message).ToLocalChecked()));
}

void throw_freed(const v8::FunctionCallbackInfo<v8::Value>& info) {
	throw_type_error(info.GetIsolate(), "the Godot object behind this value has been freed");
}

const String& cached_string(v8::Local<v8::Value> value) {
	v8::Isolate* isolate = instance->isolate;
	if (value->IsString()) return string_cache->get(isolate, value.As<v8::String>());
	return string_cache->keep(value->IsNullOrUndefined() ? String() : string_from_js(isolate, value));
}

const StringName& cached_string_name(v8::Local<v8::Value> value) {
	v8::Isolate* isolate = instance->isolate;
	if (value->IsString()) return string_name_cache->get(isolate, value.As<v8::String>());
	return string_name_cache->keep(value->IsNullOrUndefined() ? StringName() : StringName(string_from_js(isolate, value)));
}

const godot::Variant& cached_string_name_variant(v8::Local<v8::String> value) {
	return name_variant_cache->get(instance->isolate, value).value;
}

const godot::NodePath& cached_node_path(v8::Local<v8::Value> value) {
	v8::Isolate* isolate = instance->isolate;
	if (value->IsString()) return node_path_cache->get(isolate, value.As<v8::String>());
	return node_path_cache->keep(value->IsNullOrUndefined() ? godot::NodePath() : godot::NodePath(string_from_js(isolate, value)));
}

bool object_argument(const v8::FunctionCallbackInfo<v8::Value>& info, int index, void* tag, GDExtensionObjectPtr& out) {
	v8::Local<v8::Value> value = info[index];
	out = nullptr;
	if (value->IsNullOrUndefined()) return true;
	if (value->IsObject()) {
		v8::Local<v8::Object> object = value.As<v8::Object>();
		if (object->InternalFieldCount() > 0) {
			GDExtensionObjectPtr owner = object->GetAlignedPointerFromInternalField(0);
			if (owner == nullptr) {
				throw_freed(info);
				return false;
			}
			if (tag != nullptr && godot::gdextension_interface::object_cast_to(owner, tag) == nullptr) {
				throw_type_error(info.GetIsolate(), "an argument is a Godot object of the wrong class");
				return false;
			}
			out = owner;
			return true;
		}
	}
	throw_type_error(info.GetIsolate(), "an argument must be a Godot object or null");
	return false;
}

v8::Local<v8::Value> wrap(GDExtensionObjectPtr owner, bool owns_reference) {
	return instance->wrap(owner, owns_reference);
}

#if TYPESCRIPT_V8_EMBEDDED_ICU_DATA
extern "C" const char icusmdt78_dat[];
extern "C" void udata_setCommonData_78(const void* data, int* error);
#endif

void initialize_unicode() {
#if TYPESCRIPT_V8_EMBEDDED_ICU_DATA
	int error = 0;
	udata_setCommonData_78(icusmdt78_dat, &error);
	if (error > 0) godot::UtilityFunctions::push_error("TypeScript: ICU did not accept its data (error ", error, ")");
#endif
	v8::V8::InitializeICU();
}

Runtime* Runtime::on_owning_thread() {
	Runtime* runtime = existing();
	if (runtime == nullptr) return nullptr;
	if (on_main_thread()) return runtime;
	godot::UtilityFunctions::push_error("JavaScript runs on the main thread only; a call from another thread was refused");
	return nullptr;
}

v8::Platform* Runtime::current_platform() {
	return platform == nullptr ? nullptr : platform->inner();
}

WakingPlatform* Runtime::waking_platform() {
	return platform;
}

v8::ArrayBuffer::Allocator* Runtime::current_allocator() {
	return allocator;
}

// Every entry point Godot calls off the main thread answers before reaching this, so a refusal here is a bug the
// threads runner counts; built on a loader thread's small stack, the runtime crashed the process.
Runtime* Runtime::get() {
	if (shut) return nullptr;
	if (!on_main_thread()) {
		godot::count(godot::thread_counters.runtime_refused_off_main_thread);
		godot::UtilityFunctions::push_error("TypeScript: the runtime was asked for off the main thread; this is a bug in the extension");
		return nullptr;
	}
	if (instance == nullptr) instance = new Runtime();
	return instance;
}

void Runtime::frame() {
	Runtime* runtime = existing();
	if (runtime == nullptr) return;
	run_releases_on_main_thread();
	free_retired_names();
	v8::HandleScope scope(runtime->isolate);
	while (v8::platform::PumpMessageLoop(platform->inner(), runtime->isolate)) {
	}
	deliver_worker_events(*runtime);
	runtime->isolate->PerformMicrotaskCheckpoint();
	if (runtime->layer_code_cache_frames_left > 0 && --runtime->layer_code_cache_frames_left == 0) runtime->write_layer_code_cache();
	runtime->report_unhandled_rejections();
	if (runtime->inspector != nullptr) runtime->inspector->poll_between_frames();
}

void Runtime::finish() {
	Runtime* runtime = existing();
	if (runtime == nullptr) return;
	v8::HandleScope scope(runtime->isolate);
	runtime->isolate->PerformMicrotaskCheckpoint();
	runtime->report_unhandled_rejections();
}

void Runtime::report_unhandled_rejections() {
	if (unhandled_rejections.empty()) return;
	auto pending = std::move(unhandled_rejections);
	unhandled_rejections.clear();
	v8::HandleScope scope(isolate);
	for (auto& rejection : pending) {
		v8::Local<v8::Value> reason = rejection.second.Get(isolate);
		v8::Local<v8::Value> stack;
		if (reason->IsObject() && reason.As<v8::Object>()->Get(local_context(), v8::String::NewFromUtf8Literal(isolate, "stack")).ToLocal(&stack) && stack->IsString()) reason = stack;
		godot::UtilityFunctions::push_error("TypeScript: unhandled promise rejection: ", string_from_js(isolate, reason));
	}
}

void Runtime::run_prelude() {
	String prelude = godot::ProjectSettings::get_singleton()->get_setting("typescript/prelude", String());
	if (prelude.is_empty()) return;
	v8::HandleScope scope(isolate);
	String path = prelude_path();
	String error;
	v8::Local<v8::Module> module;
	if (path.is_empty() || !module_at(path, error).ToLocal(&module) || evaluate_now(module, error).IsEmpty())
		godot::UtilityFunctions::push_error("TypeScript: the prelude ", prelude, " did not run: ", error);
}

void Runtime::shut_down() {
	// Join worker threads before tearing down bindings and the shared ArrayBuffer allocator.
	terminate_all_workers();
	if (instance != nullptr) {
		run_releases_on_main_thread();
		instance->loaded_scripts.clear();
		instance->module_paths.clear();
		instance->godot_module.Reset();
		instance->type_stripper.reset(); // its v8::Globals must go before the isolate does
		instance->stripped_worker_modules.clear();
		v8::HandleScope scope(instance->isolate);
		shut_down_bindings();
		delete instance->inspector;
		instance->inspector = nullptr;
	}
	shut = true;
	running = nullptr;
	script_engine::running = false;
	free_bindings();
}

namespace {

constexpr size_t COLLECTIONS_KEPT = 100000;
const char* const COLLECTION_TYPE_NAMES[5] = {"scavenge", "minor_mark_sweep", "mark_sweep_compact", "incremental_marking", "process_weak_callbacks"};

int collection_type_index(v8::GCType type) {
	for (int index = 0; index < 5; index++) {
		if (type == (1 << index)) return index;
	}
	return -1;
}

void collection_started(v8::Isolate*, v8::GCType type, v8::GCCallbackFlags, void* data) {
	Runtime* runtime = static_cast<Runtime*>(data);
	runtime->collections_started.emplace_back(collection_type_index(type), static_cast<int64_t>(godot::Time::get_singleton()->get_ticks_usec()));
}

void collection_finished(v8::Isolate*, v8::GCType type, v8::GCCallbackFlags, void* data) {
	Runtime* runtime = static_cast<Runtime*>(data);
	int index = collection_type_index(type);
	if (runtime->collections_started.empty() || index < 0) return;
	auto started = runtime->collections_started.back();
	runtime->collections_started.pop_back();
	int64_t duration = static_cast<int64_t>(godot::Time::get_singleton()->get_ticks_usec()) - started.second;
	GarbageCollectionTotals& totals = runtime->collection_totals[index];
	totals.count += 1;
	totals.total_usec += duration;
	if (duration > totals.max_usec) totals.max_usec = duration;
	if (runtime->collections.size() < COLLECTIONS_KEPT) runtime->collections.push_back({index, started.second, duration});
}

}

void Runtime::add_engine_statistics(godot::Dictionary& result, bool drain) {
	result["engine"] = "v8";
	result["function_callables"] = function_callable_count();
	result["workers"] = worker_statistics();
	v8::HeapStatistics statistics;
	isolate->GetHeapStatistics(&statistics);
	godot::Dictionary heap;
	heap["used"] = static_cast<int64_t>(statistics.used_heap_size());
	heap["total"] = static_cast<int64_t>(statistics.total_heap_size());
	heap["limit"] = static_cast<int64_t>(statistics.heap_size_limit());
	result["heap"] = heap;
	godot::Dictionary collections_result;
	int64_t count = 0;
	int64_t total = 0;
	int64_t longest = 0;
	godot::Dictionary by_type;
	for (int index = 0; index < 5; index++) {
		const GarbageCollectionTotals& totals = collection_totals[index];
		godot::Dictionary entry;
		entry["count"] = totals.count;
		entry["total_usec"] = totals.total_usec;
		entry["max_usec"] = totals.max_usec;
		by_type[COLLECTION_TYPE_NAMES[index]] = entry;
		count += totals.count;
		total += totals.total_usec;
		if (totals.max_usec > longest) longest = totals.max_usec;
	}
	collections_result["count"] = count;
	collections_result["total_usec"] = total;
	collections_result["max_usec"] = longest;
	collections_result["by_type"] = by_type;
	godot::Array events;
	for (const GarbageCollection& collection : collections) {
		godot::Array event;
		event.push_back(COLLECTION_TYPE_NAMES[collection.type]);
		event.push_back(collection.start_usec);
		event.push_back(collection.duration_usec);
		events.push_back(event);
	}
	collections_result["events"] = events;
	result["collections"] = collections_result;
	if (drain) collections.clear();
}

Runtime::Runtime() {
	set_configured_v8_flags();
	start_bindings();
	platform = new WakingPlatform(v8::platform::NewDefaultPlatform());
	initialize_unicode();
	v8::V8::InitializePlatform(platform);
	v8::V8::Initialize();
	allocator = v8::ArrayBuffer::Allocator::NewDefaultAllocator();
	v8::Isolate::CreateParams params;
	params.array_buffer_allocator = allocator;
	isolate = v8::Isolate::New(params);
	// Promise callbacks run once per frame, at frame()'s checkpoint, as the browser runs them once its frame's task
	// returns; V8's default would run them after every call from the engine into JavaScript.
	isolate->SetMicrotasksPolicy(v8::MicrotasksPolicy::kExplicit);
	isolate->Enter();
	instance = this;
	running = this;
	script_engine::running = true;
	type_stripper = std::make_unique<TypeStripper>(this);
	string_cache = new StringCache<String>();
	string_name_cache = new StringCache<StringName>();
	node_path_cache = new StringCache<godot::NodePath>();
	name_variant_cache = new StringCache<NameVariant>();
	v8::HandleScope scope(isolate);
	class_key.Reset(isolate, v8::Private::New(isolate, v8::String::NewFromUtf8Literal(isolate, "godot.class")));
	script_key.Reset(isolate, v8::Private::New(isolate, v8::String::NewFromUtf8Literal(isolate, "godot.script")));
	editable_key.Reset(isolate, v8::Symbol::New(isolate, v8::String::NewFromUtf8Literal(isolate, "editable")));
	build_classes();
	v8::Local<v8::Context> created = v8::Context::New(isolate);
	created->Enter();
	context.Reset(isolate, created);
	start_inspector_if_requested(created);
	godot::EngineDebugger* editor_debugger = godot::EngineDebugger::get_singleton();
	if (inspector != nullptr || (editor_debugger != nullptr && editor_debugger->is_active())) isolate->SetCaptureStackTraceForUncaughtExceptions(true, 32);
	isolate->SetPromiseRejectCallback(promise_rejected);
	isolate->AddGCPrologueCallback(collection_started, this);
	isolate->AddGCEpilogueCallback(collection_finished, this);
	isolate->SetHostImportModuleDynamicallyCallback(import_dynamically);
	isolate->SetHostInitializeImportMetaObjectCallback(initialize_import_meta);
	install_layer();
	if (inspector != nullptr) {
		inspector->forward_console();
		inspector->wait_for_debugger();
	}
	run_prelude();
	if (inspector != nullptr) inspector->break_on_start();
	evaluate_at_start();
}

// typescript/modules/evaluate_at_start's modules, before the first script class is used: natively "at start-up" is
// when JavaScript is first used, which can be a start-up module's own compile. Each module evaluates during its
// import() call; only the promise settles at the frame's checkpoint.
void Runtime::evaluate_at_start() {
	godot::PackedStringArray prefixes;
	for (const std::string& entry : current_module_settings()->evaluate_at_start) prefixes.push_back(string_from_utf8(entry));
	if (prefixes.is_empty()) return;
	v8::HandleScope scope(isolate);
	v8::Local<v8::Context> local = local_context();
	v8::Local<v8::Value> evaluate_ahead;
	if (!namespace_object.Get(isolate)->Get(local, v8::String::NewFromUtf8Literal(isolate, "evaluate_ahead")).ToLocal(&evaluate_ahead) || !evaluate_ahead->IsFunction()) return;
	v8::TryCatch caught(isolate);
	v8::Local<v8::Value> argument = to_js(godot::Variant(prefixes));
	// --inspect-brk's pause skips the layer's evaluate_ahead and lands in the first module it evaluates:
	// import_dynamically schedules it again just before a module evaluates.
	if (inspector != nullptr) inspector->suspend_scheduled_pause();
	if (evaluate_ahead.As<v8::Function>()->Call(local, v8::Undefined(isolate), 1, &argument).IsEmpty()) report(caught, "evaluating typescript/modules/evaluate_at_start");
	if (inspector != nullptr) inspector->resume_scheduled_pause();
}

void Runtime::start_inspector_if_requested(v8::Local<v8::Context> inspected_context) {
	godot::OS* os = godot::OS::get_singleton();
	bool is_allowed_in_release = godot::ProjectSettings::get_singleton()->get_setting("typescript/v8/debugger/allow_in_release", false);
	InspectorRequest request = inspector_request_from(os->get_cmdline_user_args(), os->is_debug_build(), is_allowed_in_release);
	if (const InspectorRefused* refused = std::get_if<InspectorRefused>(&request)) godot::UtilityFunctions::push_error(refused->reason);
	if (const InspectorListen* listen = std::get_if<InspectorListen>(&request)) inspector = Inspector::start(isolate, inspected_context, *listen);
}

namespace {

godot::Object* object_of(GDExtensionObjectPtr owner) {
	return owner == nullptr ? nullptr : godot::ObjectDB::get_instance(godot::ObjectID(godot::gdextension_interface::object_get_instance_id(owner)));
}

// ResourceLoader.load_threaded_get(path): the generated marshaller's ptrcall, then every placeholder the load made
// that the result reaches is set up, before JavaScript sees the result.
void load_threaded_get_marshaller(const v8::FunctionCallbackInfo<v8::Value>& info) {
	const MethodData* data = method_data(info);
	GDExtensionObjectPtr self = receiver(info);
	if (self == nullptr) return throw_freed(info);
	const String& path = cached_string(info[0]);
	const GDExtensionConstTypePtr args[1] = {path._native_ptr()};
	GDExtensionObjectPtr loaded = nullptr;
	godot::gdextension_interface::object_method_bind_ptrcall(data->bind, self, args, &loaded);
	godot::set_up_placeholders_reachable_from(object_of(loaded));
	info.GetReturnValue().Set(wrap(loaded, data->returns_reference));
}

// ResourceLoader.load(path, type_hint, cache_mode): a load of a path being loaded in the background waits for that
// load and returns its resource, placeholders and all.
void load_marshaller(const v8::FunctionCallbackInfo<v8::Value>& info) {
	const MethodData* data = method_data(info);
	GDExtensionObjectPtr self = receiver(info);
	if (self == nullptr) return throw_freed(info);
	const String& path = cached_string(info[0]);
	const String& type_hint = cached_string(info[1]);
	int64_t cache_mode = integer_at(info, 2);
	const GDExtensionConstTypePtr args[3] = {path._native_ptr(), type_hint._native_ptr(), &cache_mode};
	GDExtensionObjectPtr loaded = nullptr;
	godot::gdextension_interface::object_method_bind_ptrcall(data->bind, self, args, &loaded);
	godot::set_up_placeholders_reachable_from(object_of(loaded));
	info.GetReturnValue().Set(wrap(loaded, data->returns_reference));
}

struct HandWrittenMarshaller {
	const char* class_name;
	const char* method_name;
	uint32_t hash;
	v8::FunctionCallback marshaller;
};

// generator/generate.ts reads this table, one entry a line, and stops generation when a method is missing from
// extension_api.json or has another hash.
const HandWrittenMarshaller HAND_WRITTEN_MARSHALLERS[] = {
	{"ResourceLoader", "load_threaded_get", 1748875256u, load_threaded_get_marshaller},
	{"ResourceLoader", "load", 3358495409u, load_marshaller},
};

v8::FunctionCallback marshaller_of(const ClassEntry& entry, const MethodEntry& method) {
	for (const HandWrittenMarshaller& written : HAND_WRITTEN_MARSHALLERS)
		if (method.hash == written.hash && std::string(entry.name) == written.class_name && std::string(method.name) == written.method_name) return written.marshaller;
	return method.marshaller;
}

}

void Runtime::build_classes() {
	classes.resize(class_count);
	std::vector<v8::Local<v8::FunctionTemplate>> templates(class_count);
	for (int index = 0; index < class_count; ++index) {
		const ClassEntry& entry = jsb::classes[index];
		v8::Local<v8::FunctionTemplate> created = v8::FunctionTemplate::New(isolate, construct_callback, v8::Integer::New(isolate, index));
		created->SetClassName(v8::String::NewFromUtf8(isolate, entry.name).ToLocalChecked());
		created->InstanceTemplate()->SetInternalFieldCount(1);
		// Every object of a class has the same own properties from the start: an object given its editable's slot at
		// its first edit would differ from the others of its class, and the layer's accessors, shared by them all,
		// would slow down.
		created->InstanceTemplate()->Set(editable_key.Get(isolate), v8::Undefined(isolate), v8::DontEnum);
		templates[index] = created;
		classes[index].name = StringName(entry.name);
		classes[index].tag = godot::gdextension_interface::classdb_get_class_tag(classes[index].name._native_ptr());
		class_by_name.insert(classes[index].name, index);
	}
	for (int index = 0; index < class_count; ++index) {
		const ClassEntry& entry = jsb::classes[index];
		if (entry.parent >= 0) templates[index]->Inherit(templates[entry.parent]);
		// A class this run of Godot lacks has a null tag: an editor class in an export template, or a class a build
		// leaves out. Asking for its binds would print an error per method.
		int method_count = classes[index].tag == nullptr ? 0 : entry.method_count;
		for (int at = 0; at < method_count; ++at) {
			const MethodEntry& method = entry.methods[at];
			StringName method_name(method.name);
			GDExtensionMethodBindPtr bind = godot::gdextension_interface::classdb_get_method_bind(classes[index].name._native_ptr(), method_name._native_ptr(), method.hash);
			if (bind == nullptr) continue;
			auto data = std::make_unique<MethodData>();
			data->bind = bind;
			data->returns_reference = method.returns_reference;
			data->tag_count = method.object_argument_count;
			data->string_name_arguments = method.string_name_arguments;
			for (int tag = 0; tag < method.object_argument_count; ++tag) {
				StringName tag_class(method.object_classes[tag]);
				data->tags[tag] = godot::gdextension_interface::classdb_get_class_tag(tag_class._native_ptr());
			}
			std::string native_name = std::string("$") + method.name;
			v8::Local<v8::Signature> signature = method.is_static ? v8::Local<v8::Signature>() : v8::Signature::New(isolate, templates[index]);
			v8::Local<v8::FunctionTemplate> function = v8::FunctionTemplate::New(isolate, marshaller_of(entry, method), v8::External::New(isolate, data.get()), signature, 0, v8::ConstructorBehavior::kThrow);
			v8::Local<v8::String> key = v8::String::NewFromUtf8(isolate, native_name.c_str()).ToLocalChecked();
			if (method.is_static)
				templates[index]->Set(key, function);
			else
				templates[index]->PrototypeTemplate()->Set(key, function);
			if (std::string(entry.name) == "RefCounted" && std::string(method.name) == "init_ref") init_ref_method = data.get();
			if (std::string(entry.name) == "Object" && std::string(method.name) == "set_script") set_script_method = data.get();
			if (std::string(entry.name) == "Object" && std::string(method.name) == "notification") notification_method = data.get();
			method_data.push_back(std::move(data));
		}
		if (std::string(entry.name) == "Object") {
			templates[index]->PrototypeTemplate()->Set(isolate, "free", v8::FunctionTemplate::New(isolate, free_callback, {}, v8::Signature::New(isolate, templates[index])));
		}
		classes[index].template_.Reset(isolate, templates[index]);
		classes[index].instance_template.Reset(isolate, templates[index]->InstanceTemplate());
	}
}

void Runtime::install_layer() {
	v8::Local<v8::Context> local = local_context();
	v8::Local<v8::ObjectTemplate> namespace_template = v8::ObjectTemplate::New(isolate);
	v8::Local<v8::ObjectTemplate> classes_template = v8::ObjectTemplate::New(isolate);
	std::unordered_map<std::string, bool> singleton_names;
	for (int index = 0; index < singleton_count; ++index) singleton_names[singletons[index].name] = true;
	for (int index = 0; index < class_count; ++index) {
		v8::Local<v8::String> key = v8::String::NewFromUtf8(isolate, jsb::classes[index].name).ToLocalChecked();
		classes_template->SetLazyDataProperty(key, lazy_class, v8::Integer::New(isolate, index));
		if (!singleton_names.count(jsb::classes[index].name)) namespace_template->SetLazyDataProperty(key, lazy_class, v8::Integer::New(isolate, index));
		if (std::string(jsb::classes[index].name) == "Object") namespace_template->SetLazyDataProperty(v8::String::NewFromUtf8Literal(isolate, "GodotObject"), lazy_class, v8::Integer::New(isolate, index));
	}
	for (int index = 0; index < singleton_count; ++index) {
		v8::Local<v8::String> key = v8::String::NewFromUtf8(isolate, singletons[index].name).ToLocalChecked();
		namespace_template->SetLazyDataProperty(key, lazy_singleton, v8::Integer::New(isolate, index));
	}
	v8::Local<v8::Object> namespace_local = namespace_template->NewInstance(local).ToLocalChecked();
	v8::Local<v8::Object> classes_local = classes_template->NewInstance(local).ToLocalChecked();
	namespace_object.Reset(isolate, namespace_local);
	classes_object.Reset(isolate, classes_local);
	namespace_local->Set(local, v8::String::NewFromUtf8Literal(isolate, "classes"), classes_local).Check();
	for (int index = 0; index < utility_count; ++index) {
		auto data = std::make_unique<MethodData>();
		StringName name(utilities[index].name);
		data->utility = godot::gdextension_interface::variant_get_ptr_utility_function(name._native_ptr(), utilities[index].hash);
		if (data->utility == nullptr) continue;
		std::string native_name = std::string("$") + utilities[index].name;
		v8::Local<v8::Function> function = v8::Function::New(local, utilities[index].marshaller, v8::External::New(isolate, data.get())).ToLocalChecked();
		namespace_local->Set(local, v8::String::NewFromUtf8(isolate, native_name.c_str()).ToLocalChecked(), function).Check();
		method_data.push_back(std::move(data));
	}
	namespace_local->Set(local, v8::String::NewFromUtf8Literal(isolate, "$value_method"), v8::Function::New(local, value_method).ToLocalChecked()).Check();
	namespace_local->Set(local, v8::String::NewFromUtf8Literal(isolate, "$value_static"), v8::Function::New(local, value_static).ToLocalChecked()).Check();
	namespace_local->Set(local, v8::String::NewFromUtf8Literal(isolate, "$default_resource"), v8::Function::New(local, default_resource).ToLocalChecked()).Check();
	namespace_local->Set(local, v8::String::NewFromUtf8Literal(isolate, "$module_manifest"), v8::Function::New(local, module_manifest).ToLocalChecked()).Check();
	namespace_local->Set(local, v8::String::NewFromUtf8Literal(isolate, "$add_pack_modules"), v8::Function::New(local, add_pack_modules).ToLocalChecked()).Check();
	namespace_local->Set(local, v8::String::NewFromUtf8Literal(isolate, "$worker_start"), v8::Function::New(local, start_worker).ToLocalChecked()).Check();
	namespace_local->Set(local, v8::String::NewFromUtf8Literal(isolate, "$worker_post"), v8::Function::New(local, post_to_worker).ToLocalChecked()).Check();
	namespace_local->Set(local, v8::String::NewFromUtf8Literal(isolate, "$worker_terminate"), v8::Function::New(local, terminate_worker).ToLocalChecked()).Check();
	namespace_local->Set(local, v8::String::NewFromUtf8Literal(isolate, "$editable"), editable_key.Get(isolate)).Check();
	v8::Local<v8::ArrayBuffer> buffer = v8::ArrayBuffer::New(isolate, 16 * sizeof(double));
	v8::Local<v8::Float64Array> scratch_local = v8::Float64Array::New(buffer, 0, 16);
	scratch_data = static_cast<double*>(buffer->Data());
	scratch_array.Reset(isolate, scratch_local);
	v8::Local<v8::Object> installers_local = v8::Object::New(isolate);
	installers.Reset(isolate, installers_local);
	v8::TryCatch caught(isolate);
	v8::Local<v8::Script> script;
	v8::Local<v8::Value> layer;
	String cache_path = layer_code_cache_path();
	godot::PackedByteArray cache_bytes;
	if (!cache_path.is_empty() && godot::FileAccess::file_exists(cache_path)) cache_bytes = godot::FileAccess::get_file_as_bytes(cache_path);
	v8::ScriptCompiler::CachedData* cached = cache_bytes.is_empty() ? nullptr : new v8::ScriptCompiler::CachedData(cache_bytes.ptr(), static_cast<int>(cache_bytes.size()));
	v8::ScriptCompiler::Source compile_source(v8::String::NewFromUtf8(isolate, layer_source).ToLocalChecked(), cached);
	if (!v8::ScriptCompiler::Compile(local, &compile_source, cached != nullptr ? v8::ScriptCompiler::kConsumeCodeCache : v8::ScriptCompiler::kNoCompileOptions).ToLocal(&script) || !script->Run(local).ToLocal(&layer)) {
		report(caught, "the JS layer");
		return;
	}
	if (cached != nullptr) godot::UtilityFunctions::print_verbose("TypeScript: code cache ", cache_path, cached->rejected ? " rejected" : " accepted");
	if (!cache_path.is_empty() && (cached == nullptr || cached->rejected)) {
		layer_script.Reset(isolate, script->GetUnboundScript());
		layer_code_cache_to_write = cache_path;
	}
	v8::Local<v8::Value> arguments[3] = {namespace_local, scratch_local, installers_local};
	if (layer.As<v8::Function>()->Call(local, local->Global(), 3, arguments).IsEmpty()) {
		report(caught, "the JS layer");
		return;
	}
	v8::Local<v8::Value> declaration_entry = namespace_local->Get(local, v8::String::NewFromUtf8Literal(isolate, "$declaration_entry")).ToLocalChecked();
	v8::Local<v8::Value> resolve_onready = namespace_local->Get(local, v8::String::NewFromUtf8Literal(isolate, "$resolve_onready")).ToLocalChecked();
	if (declaration_entry->IsFunction()) declaration_entry_function.Reset(isolate, declaration_entry.As<v8::Function>());
	if (resolve_onready->IsFunction()) resolve_onready_function.Reset(isolate, resolve_onready.As<v8::Function>());
	const char* value_names[] = {"Vector2", "Vector2i", "Rect2", "Rect2i", "Vector3", "Vector3i", "Transform2D", "Vector4", "Vector4i", "Plane", "Quaternion", "AABB", "Basis", "Transform3D", "Projection", "Color", "RID"};
	const Variant::Type value_types[] = {Variant::VECTOR2, Variant::VECTOR2I, Variant::RECT2, Variant::RECT2I, Variant::VECTOR3, Variant::VECTOR3I, Variant::TRANSFORM2D, Variant::VECTOR4, Variant::VECTOR4I, Variant::PLANE, Variant::QUATERNION, Variant::AABB, Variant::BASIS, Variant::TRANSFORM3D, Variant::PROJECTION, Variant::COLOR, Variant::RID};
	for (size_t at = 0; at < sizeof(value_types) / sizeof(value_types[0]); ++at) {
		v8::Local<v8::Value> constructor = namespace_local->Get(local, v8::String::NewFromUtf8(isolate, value_names[at]).ToLocalChecked()).ToLocalChecked();
		if (!constructor->IsFunction()) continue;
		value_constructors[value_types[at]].Reset(isolate, constructor.As<v8::Function>());
		v8::Local<v8::Object> prototype = constructor.As<v8::Function>()->Get(local, v8::String::NewFromUtf8Literal(isolate, "prototype")).ToLocalChecked().As<v8::Object>();
		value_prototypes[prototype->GetIdentityHash()] = {v8::Global<v8::Object>(isolate, prototype), value_types[at]};
	}
	v8::Local<v8::Script> chain_script = v8::Script::Compile(local, v8::String::NewFromUtf8Literal(isolate, "(promise, exported) => promise.then(() => exported)")).ToLocalChecked();
	namespace_after.Reset(isolate, chain_script->Run(local).ToLocalChecked().As<v8::Function>());
}

// Runs a few frames after the godot module has evaluated, so the cache also holds the bytecode of every class
// installer, and the first frame does not pay for CreateCodeCache and the file.
void Runtime::write_layer_code_cache() {
	if (layer_code_cache_to_write.is_empty()) return;
	String path = layer_code_cache_to_write;
	layer_code_cache_to_write = String();
	std::unique_ptr<v8::ScriptCompiler::CachedData> data(v8::ScriptCompiler::CreateCodeCache(layer_script.Get(isolate)));
	layer_script.Reset();
	if (data == nullptr || data->length <= 0) return;
	String directory = path.get_base_dir();
	godot::DirAccess::make_dir_recursive_absolute(directory);
	String written = path.get_basename() + "." + String::num_int64(godot::OS::get_singleton()->get_process_id()) + ".tmp";
	godot::Ref<godot::FileAccess> file = godot::FileAccess::open(written, godot::FileAccess::WRITE);
	if (file.is_null()) return;
	file->store_buffer(data->data, static_cast<uint64_t>(data->length));
	bool stored = file->get_error() == godot::OK;
	file->close();
	if (!stored || godot::DirAccess::rename_absolute(written, path) != godot::OK) {
		godot::DirAccess::remove_absolute(written);
		return;
	}
	godot::UtilityFunctions::print_verbose("TypeScript: code cache ", path, " written, ", data->length, " bytes");
	remove_old_layer_code_caches(directory);
}

v8::Local<v8::String> Runtime::property_key(const godot::StringName& name) {
	const v8::Eternal<v8::String>* found = property_keys.getptr(name);
	if (found != nullptr) return found->Get(isolate);
	godot::CharString text = godot::String(name).utf8();
	v8::Local<v8::String> key = v8::String::NewFromUtf8(isolate, text.get_data(), v8::NewStringType::kInternalized, text.length()).ToLocalChecked();
	if (property_keys.size() < PROPERTY_KEYS_KEPT) property_keys.insert(name, v8::Eternal<v8::String>(isolate, key));
	return key;
}

v8::Local<v8::Function> Runtime::ensure_class(int index) {
	ClassState& state = classes[index];
	if (state.installed) return state.constructor.Get(isolate);
	int parent = jsb::classes[index].parent;
	v8::Local<v8::Function> parent_constructor;
	if (parent >= 0) parent_constructor = ensure_class(parent);
	v8::Local<v8::Context> local = local_context();
	v8::Local<v8::Function> constructor = state.template_.Get(isolate)->GetFunction(local).ToLocalChecked();
	if (!parent_constructor.IsEmpty()) constructor->SetPrototypeV2(local, parent_constructor).Check();
	state.constructor.Reset(isolate, constructor);
	state.installed = true;
	v8::Local<v8::Object> prototype = constructor->Get(local, v8::String::NewFromUtf8Literal(isolate, "prototype")).ToLocalChecked().As<v8::Object>();
	prototype->SetPrivate(local, class_key.Get(isolate), v8::Integer::New(isolate, index)).Check();
	v8::Local<v8::Value> installer;
	if (installers.Get(isolate)->Get(local, v8::String::NewFromUtf8(isolate, jsb::classes[index].name).ToLocalChecked()).ToLocal(&installer) && installer->IsFunction()) {
		v8::TryCatch caught(isolate);
		v8::Local<v8::Value> arguments[2] = {prototype, constructor};
		if (installer.As<v8::Function>()->Call(local, local->Global(), 2, arguments).IsEmpty()) report(caught, String("installing ") + jsb::classes[index].name);
	}
	return constructor;
}

int Runtime::class_index_of_name(const StringName& name) const {
	const int* found = class_by_name.getptr(name);
	return found == nullptr ? -1 : *found;
}

int Runtime::class_index_of(GDExtensionObjectPtr owner) const {
	StringName name;
	godot::gdextension_interface::object_get_class_name(owner, godot::gdextension_interface::library, name._native_ptr());
	godot::ClassDBSingleton* class_db = godot::ClassDBSingleton::get_singleton();
	while (name != StringName()) {
		int index = class_index_of_name(name);
		if (index >= 0) return index;
		name = class_db->get_parent_class(name);
	}
	return class_index_of_name("Object");
}

void Runtime::attach(V8Binding* binding, v8::Local<v8::Object> object, bool owns_reference) {
	bool releases_old = false;
	if (!binding->wrapper.IsEmpty() && !(binding->wrapper == object)) {
		releases_old = binding->ref_counted && binding->holds_reference;
		binding->wrapper.ClearWeak();
		binding->replaced.emplace_back(isolate, binding->wrapper.Get(isolate));
		binding->replaced.back().SetWeak();
	}
	binding->wrapper.Reset(isolate, object);
	adopt_wrapper(binding, releases_old, owns_reference);
}

v8::Local<v8::Value> Runtime::wrap(GDExtensionObjectPtr owner, bool owns_reference) {
	if (owner == nullptr) return v8::Null(isolate);
	V8Binding* binding = v8_binding(binding_of(owner));
	if (!binding->wrapper.IsEmpty()) {
		if (owns_reference) unreference(owner);
		return binding->wrapper.Get(isolate);
	}
	// A placeholder's owner gets the script's own object: its first handing to JavaScript sets it up.
	if (godot::thread_counters.placeholders_waiting.load(std::memory_order_relaxed) > 0 && godot::set_up_placeholder_of_owner(owner) && !binding->wrapper.IsEmpty()) {
		if (owns_reference) unreference(owner);
		return binding->wrapper.Get(isolate);
	}
	int index = class_index_of(owner);
	ensure_class(index);
	v8::Local<v8::Object> object = classes[index].instance_template.Get(isolate)->NewInstance(local_context()).ToLocalChecked();
	object->SetAlignedPointerInInternalField(0, owner);
	attach(binding, object, owns_reference);
	return object;
}

String Runtime::exception_text(v8::TryCatch& caught) const {
	String text = string_from_js(isolate, caught.Exception());
	v8::Local<v8::Value> stack;
	if (caught.StackTrace(local_context()).ToLocal(&stack) && stack->IsString()) text = string_from_js(isolate, stack);
	return text;
}

void Runtime::report(v8::TryCatch& caught, const String& where) const {
	String text = exception_text(caught);
	godot::UtilityFunctions::push_error("JavaScript error in ", where, ": ", text);
	if (inspector != nullptr) inspector->report_exception(local_context(), caught.Message(), caught.Exception(), text);
	godot::TypeScriptLanguage* language = godot::TypeScriptLanguage::get_singleton();
	if (language == nullptr || !language->is_editor_debugger_active()) return;
	String error = String("JavaScript error in ") + where + String(": ") + string_from_js(isolate, caught.Exception());
	language->break_in_editor_debugger(error, stack_levels_from_message(isolate, local_context(), caught.Message()));
}

void Runtime::forget_rejection(v8::Local<v8::Promise> promise) {
	for (size_t at = 0; at < unhandled_rejections.size(); ++at) {
		if (unhandled_rejections[at].first == promise) {
			unhandled_rejections.erase(unhandled_rejections.begin() + static_cast<std::ptrdiff_t>(at));
			return;
		}
	}
}

String Runtime::value_text(v8::Local<v8::Value> value) const {
	v8::Local<v8::Value> stack;
	if (value->IsObject() && value.As<v8::Object>()->Get(local_context(), v8::String::NewFromUtf8Literal(isolate, "stack")).ToLocal(&stack) && stack->IsString()) return string_from_js(isolate, stack);
	return string_from_js(isolate, value);
}

ImportResolution Runtime::resolve_specifier(const String& specifier, const String& referrer) const {
	return jsb::resolve_import(specifier, referrer, *current_module_settings());
}

String Runtime::prelude_path() const {
	String prelude = godot::ProjectSettings::get_singleton()->get_setting("typescript/prelude", String());
	if (prelude.is_empty()) return String();
	ImportResolution resolution = resolve_specifier(prelude, "res://");
	return resolution.outcome == ImportOutcome::Script ? resolution.path : String();
}

String Runtime::path_of_module(v8::Local<v8::Module> module) const {
	auto range = module_paths.equal_range(module->GetIdentityHash());
	for (auto entry = range.first; entry != range.second; ++entry)
		if (entry->second.first == module) return entry->second.second;
	return "res://";
}

v8::Local<v8::Module> Runtime::godot_module_local() {
	if (!godot_module.IsEmpty()) return godot_module.Get(isolate);
	v8::Local<v8::Context> local = local_context();
	v8::Local<v8::Array> names = namespace_object.Get(isolate)->GetOwnPropertyNames(local, static_cast<v8::PropertyFilter>(v8::ONLY_ENUMERABLE | v8::SKIP_SYMBOLS)).ToLocalChecked();
	std::vector<v8::Local<v8::String>> export_names;
	for (uint32_t at = 0; at < names->Length(); ++at) {
		v8::Local<v8::Value> name = names->Get(local, at).ToLocalChecked();
		if (!name->IsString() || string_from_js(isolate, name).begins_with("$")) continue;
		export_names.push_back(name.As<v8::String>());
		godot_export_names.emplace_back(isolate, name.As<v8::String>());
	}
	v8::Local<v8::Module> module = v8::Module::CreateSyntheticModule(isolate, v8::String::NewFromUtf8Literal(isolate, "godot"), v8::MemorySpan<const v8::Local<v8::String>>(export_names.data(), export_names.size()), godot_module_steps);
	godot_module.Reset(isolate, module);
	module_paths.emplace(module->GetIdentityHash(), std::make_pair(v8::Global<v8::Module>(isolate, module), String("godot")));
	return module;
}

v8::MaybeLocal<v8::Module> Runtime::compile_module(const String& source, const String& path, String& error) {
	v8::EscapableHandleScope scope(isolate);
	v8::TryCatch caught(isolate);
	v8::ScriptOrigin origin(string_to_js(isolate, path), 0, 0, false, -1, v8::Local<v8::Value>(), false, false, true);
	v8::ScriptCompiler::Source compiled_source(string_to_js(isolate, source), origin);
	v8::Local<v8::Module> module;
	if (!v8::ScriptCompiler::CompileModule(isolate, &compiled_source).ToLocal(&module)) {
		v8::Local<v8::Message> message = caught.Message();
		v8::Local<v8::Context> local = local_context();
		int line = message.IsEmpty() ? 0 : message->GetLineNumber(local).FromMaybe(0);
		if (line > 0) error = compile_error_text(path, line, message->GetStartColumn(local).FromMaybe(0) + 1, string_from_js(isolate, caught.Exception()));
		else error = path + String(": ") + exception_text(caught);
		return {};
	}
	module_paths.emplace(module->GetIdentityHash(), std::make_pair(v8::Global<v8::Module>(isolate, module), path));
	return scope.Escape(module);
}

bool Runtime::strip_types(const String& source, const String& path, StripMode mode, String& stripped, String& error) {
	if (type_stripper == nullptr) {
		error = path + String(": the JavaScript runtime has shut down");
		return false;
	}
	return type_stripper->strip(source, path, mode, stripped, error);
}

bool Runtime::strip_worker_module(const String& source, const String& path, String& stripped, String& error) {
	String source_sha256 = source.sha256_text();
	const StrippedWorkerModule* kept = stripped_worker_modules.getptr(path);
	if (kept != nullptr && kept->source_sha256 == source_sha256) {
		stripped = kept->stripped;
		return true;
	}
	if (!strip_types(source, path, StripMode::StripOnly, stripped, error)) return false;
	stripped_worker_modules.insert(path, StrippedWorkerModule{source_sha256, stripped});
	return true;
}

v8::MaybeLocal<v8::Module> Runtime::module_at(const String& path, String& error) {
	godot::Ref<godot::TypeScript> script = godot::ResourceLoader::get_singleton()->load(path);
	if (script.is_null()) {
		error = String("no JavaScript at ") + path;
		return {};
	}
	loaded_scripts[path.utf8().get_data()] = script;
	return compiled_module(*script.ptr(), error);
}

v8::MaybeLocal<v8::Object> Runtime::evaluate_now(v8::Local<v8::Module> module, String& error) {
	v8::EscapableHandleScope scope(isolate);
	v8::Local<v8::Context> local = local_context();
	v8::TryCatch caught(isolate);
	if (module->GetStatus() == v8::Module::kErrored) {
		error = value_text(module->GetException());
		return {};
	}
	if (module->GetStatus() == v8::Module::kUninstantiated && module->InstantiateModule(local, resolve_import).IsNothing()) {
		error = exception_text(caught);
		return {};
	}
	if (module->IsGraphAsync()) {
		error = "it, or a module it imports, uses top-level await. Godot needs a script's class as soon as it loads the script, so a script's imports must load synchronously: await inside _ready, or load that module with import()";
		return {};
	}
	v8::Local<v8::Value> evaluated;
	if (!module->Evaluate(local).ToLocal(&evaluated)) {
		error = exception_text(caught);
		return {};
	}
	if (evaluated->IsPromise() && evaluated.As<v8::Promise>()->State() == v8::Promise::kRejected) {
		v8::Local<v8::Promise> promise = evaluated.As<v8::Promise>();
		promise->MarkAsHandled();
		forget_rejection(promise);
		error = value_text(promise->Result());
		return {};
	}
	return scope.Escape(module->GetModuleNamespace().As<v8::Object>());
}

int Runtime::native_class_of_prototype(v8::Local<v8::Object> object) const {
	v8::Local<v8::Context> local = local_context();
	v8::Local<v8::Value> index;
	if (!object->GetPrivate(local, class_key.Get(isolate)).ToLocal(&index) || !index->IsInt32()) return -1;
	int found = index.As<v8::Int32>()->Value();
	v8::Local<v8::Value> native_prototype;
	if (!classes[found].constructor.Get(isolate)->Get(local, v8::String::NewFromUtf8Literal(isolate, "prototype")).ToLocal(&native_prototype)) return -1;
	return native_prototype->StrictEquals(object) ? found : -1;
}

int Runtime::native_base_of(v8::Local<v8::Object> prototype) const {
	v8::Local<v8::Value> current = prototype;
	while (current->IsObject()) {
		int found = native_class_of_prototype(current.As<v8::Object>());
		if (found >= 0) return found;
		current = current.As<v8::Object>()->GetPrototypeV2();
	}
	return -1;
}

void* Runtime::script_of_constructor(v8::Local<v8::Value> constructor) const {
	if (!constructor->IsFunction()) return nullptr;
	v8::Local<v8::Context> local = local_context();
	v8::Local<v8::Value> found;
	if (!constructor.As<v8::Object>()->GetPrivate(local, script_key.Get(isolate)).ToLocal(&found) || !found->IsExternal()) return nullptr;
	return found.As<v8::External>()->Value();
}

// Compiles only the script whose module's default export is this constructor: modules evaluated ahead are many, and
// compiling each would report every script's errors at the first `new`.
void* Runtime::script_from_loaded_modules(v8::Local<v8::Value> constructor) {
	v8::Local<v8::Context> local = local_context();
	for (auto& loaded : loaded_scripts) {
		godot::TypeScript* script = godot::Object::cast_to<godot::TypeScript>(loaded.second.ptr());
		if (script == nullptr || script->class_ref < 0 || script_classes[script->class_ref]->module.IsEmpty()) continue;
		v8::Local<v8::Module> module = script_classes[script->class_ref]->module.Get(isolate);
		if (module->GetStatus() != v8::Module::kEvaluated) continue;
		v8::Local<v8::Value> exported;
		if (!module->GetModuleNamespace().As<v8::Object>()->Get(local, v8::String::NewFromUtf8Literal(isolate, "default")).ToLocal(&exported) || !exported->StrictEquals(constructor)) continue;
		script->ensure();
		break;
	}
	return script_of_constructor(constructor);
}

void Runtime::set_script_of_constructor(v8::Local<v8::Function> constructor, void* script) const {
	constructor->SetPrivate(local_context(), script_key.Get(isolate), v8::External::New(isolate, script)).Check();
}

v8::MaybeLocal<v8::Object> Runtime::instantiate(v8::Local<v8::Function> constructor, GDExtensionObjectPtr owner) {
	if (constructing_owner == owner && !constructing_object.IsEmpty()) return constructing_object.Get(isolate);
	pending_owner = owner;
	v8::MaybeLocal<v8::Object> created = constructor->NewInstance(local_context(), 0, nullptr);
	pending_owner = nullptr;
	return created;
}

namespace {

void construct_callback(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Isolate* isolate = info.GetIsolate();
	Runtime* runtime = Runtime::existing();
	if (!info.IsConstructCall()) return throw_type_error(isolate, "Godot classes are constructed with new");
	int index = info.Data().As<v8::Integer>()->Value();
	const ClassEntry& entry = jsb::classes[index];
	GDExtensionObjectPtr owner = runtime->pending_owner;
	runtime->pending_owner = nullptr;
	bool created = false;
	if (owner == nullptr) {
		if (!entry.instantiable) {
			std::string message = std::string(entry.name) + " cannot be instantiated";
			return throw_type_error(isolate, message.c_str());
		}
		owner = godot::gdextension_interface::classdb_construct_object2(runtime->classes[index].name._native_ptr());
		// Null, after Godot's own error, when the running build lacks a class the API lists (no export template has
		// LightmapperRD): every call below would crash on it.
		if (owner == nullptr) {
			std::string message = std::string(entry.name) + " could not be constructed";
			return throw_type_error(isolate, message.c_str());
		}
		created = true;
		int64_t postinitialize = godot::Object::NOTIFICATION_POSTINITIALIZE;
		GDExtensionBool reversed = 0;
		const GDExtensionConstTypePtr notification_arguments[2] = {&postinitialize, &reversed};
		godot::gdextension_interface::object_method_bind_ptrcall(runtime->notification_method->bind, owner, notification_arguments, nullptr);
		if (entry.ref_counted) {
			GDExtensionBool initialized = 0;
			godot::gdextension_interface::object_method_bind_ptrcall(runtime->init_ref_method->bind, owner, nullptr, &initialized);
		}
	}
	v8::Local<v8::Object> self = info.This();
	self->SetAlignedPointerInInternalField(0, owner);
	V8Binding* binding = v8_binding(binding_of(owner));
	bool scripted = !info.NewTarget()->StrictEquals(runtime->classes[index].constructor.Get(isolate));
	binding->scripted = scripted;
	runtime->attach(binding, self, created && entry.ref_counted);
	if (created && scripted) {
		void* script = runtime->script_of_constructor(info.NewTarget());
		if (script == nullptr) script = runtime->script_from_loaded_modules(info.NewTarget());
		if (script == nullptr) return throw_type_error(isolate, "a class extending a Godot class must be loaded as a script resource");
		godot::Variant script_variant(static_cast<godot::Object*>(script));
		const GDExtensionConstTypePtr arguments[1] = {script_variant._native_ptr()};
		runtime->constructing_owner = owner;
		runtime->constructing_object.Reset(isolate, self);
		godot::gdextension_interface::object_method_bind_ptrcall(runtime->set_script_method->bind, owner, arguments, nullptr);
		runtime->constructing_owner = nullptr;
		runtime->constructing_object.Reset();
	}
}

// G.$default_resource(constructor, name): a script's resource default, which TypeScript::default_of loads once and
// holds. src/js/script.js asks for it as it installs an instance's defaults.
void default_resource(const v8::FunctionCallbackInfo<v8::Value>& info) {
	Runtime* runtime = Runtime::existing();
	godot::TypeScript* script = static_cast<godot::TypeScript*>(runtime->script_of_constructor(info[0]));
	if (script == nullptr || info.Length() < 2) return info.GetReturnValue().SetNull();
	info.GetReturnValue().Set(to_js(script->default_of(StringName(string_from_js(info.GetIsolate(), info[1])))));
}

// G.$module_manifest(): { modules, expected_to_fail }, the module list (godot::module_manifest) less each path
// ResourceLoader::exists doesn't find. Outside an export, the declarations file may still list a module deleted since
// the editor wrote it.
void module_manifest(const v8::FunctionCallbackInfo<v8::Value>& info) {
	static bool warned = false;
	String problem;
	godot::PackedStringArray listed = godot::module_manifest(problem);
	// The headless writer (--write-declarations, read as TypeScriptEditorPlugin reads it) is writing the list.
	if (!problem.is_empty() && !warned && !godot::OS::get_singleton()->get_cmdline_user_args().has("--write-declarations")) {
		warned = true;
		godot::UtilityFunctions::push_warning("TypeScript: no module manifest: ", problem, "; open the project in the editor, or run godot --headless --editor --path <project> -- --write-declarations");
	}
	godot::PackedStringArray modules;
	godot::ResourceLoader* loader = godot::ResourceLoader::get_singleton();
	for (const String& path : listed)
		if (loader->exists(path)) modules.push_back(path);
	godot::Dictionary manifest;
	manifest["modules"] = modules;
	godot::PackedStringArray expected_to_fail;
	for (const std::string& path : current_module_settings()->expected_to_fail) expected_to_fail.push_back(string_from_utf8(path));
	manifest["expected_to_fail"] = expected_to_fail;
	info.GetReturnValue().Set(to_js(manifest));
}

// G.$add_pack_modules(pack): merges a mounted pack's declarations (merge_pack_declarations) and returns
// { modules, workers }, or throws without merging when the pack is unmounted or incompatible.
void add_pack_modules(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Isolate* isolate = info.GetIsolate();
	String error;
	godot::MergedPack merged = godot::merge_pack_declarations(string_from_js(isolate, info[0]), error);
	if (!error.is_empty()) {
		isolate->ThrowException(v8::Exception::Error(string_to_js(isolate, error)));
		return;
	}
	godot::Dictionary result;
	result["modules"] = merged.modules;
	result["workers"] = merged.workers;
	info.GetReturnValue().Set(to_js(result));
}

void free_callback(const v8::FunctionCallbackInfo<v8::Value>& info) {
	GDExtensionObjectPtr owner = receiver(info);
	if (owner == nullptr) return throw_freed(info);
	if (is_ref_counted(owner)) return throw_type_error(info.GetIsolate(), "a RefCounted object is freed by dropping its references");
	godot::gdextension_interface::object_destroy(owner);
}

void lazy_class(v8::Local<v8::Name>, const v8::PropertyCallbackInfo<v8::Value>& info) {
	info.GetReturnValue().Set(Runtime::existing()->ensure_class(info.Data().As<v8::Integer>()->Value()));
}

void lazy_singleton(v8::Local<v8::Name>, const v8::PropertyCallbackInfo<v8::Value>& info) {
	int index = info.Data().As<v8::Integer>()->Value();
	const SingletonEntry& entry = singletons[index];
	StringName name(entry.name);
	Runtime* runtime = Runtime::existing();
	// The godot module's evaluation reads every singleton, and Godot prints an error for one it refuses: an editor
	// singleton outside the editor, or one this build lacks.
	godot::Engine* engine = godot::Engine::get_singleton();
	bool editor_only_in_game = entry.class_index >= 0 && jsb::classes[entry.class_index].editor_only && !engine->is_editor_hint();
	if (editor_only_in_game || !engine->has_singleton(name)) {
		v8::Isolate* isolate = info.GetIsolate();
		v8::Local<v8::Context> local = runtime->local_context();
		v8::Local<v8::Value> make_stand_in = runtime->namespace_object.Get(isolate)->Get(local, v8::String::NewFromUtf8Literal(isolate, "$singleton_stand_in")).ToLocalChecked();
		v8::Local<v8::Value> arguments[2] = {v8::String::NewFromUtf8(isolate, entry.name).ToLocalChecked(), v8::Boolean::New(isolate, editor_only_in_game)};
		v8::Local<v8::Value> stand_in;
		if (make_stand_in->IsFunction() && make_stand_in.As<v8::Function>()->Call(local, v8::Undefined(isolate), 2, arguments).ToLocal(&stand_in)) info.GetReturnValue().Set(stand_in);
		return;
	}
	GDExtensionObjectPtr owner = godot::gdextension_interface::global_get_singleton(name._native_ptr());
	v8::Local<v8::Value> wrapped = runtime->wrap(owner, false);
	if (wrapped->IsObject()) {
		v8::Isolate* isolate = info.GetIsolate();
		v8::Local<v8::Context> local = runtime->local_context();
		v8::Local<v8::Object> singleton = wrapped.As<v8::Object>();
		Binding* binding = binding_of(owner);
		binding->scripted = true;
		update_strength(binding);
		int class_index = runtime->class_index_of(owner);
		while (class_index >= 0) {
			v8::Local<v8::Function> constructor = runtime->ensure_class(class_index);
			v8::Local<v8::Array> keys = constructor->GetOwnPropertyNames(local, static_cast<v8::PropertyFilter>(v8::ONLY_ENUMERABLE | v8::SKIP_SYMBOLS)).ToLocalChecked();
			for (uint32_t at = 0; at < keys->Length(); ++at) {
				v8::Local<v8::Value> key = keys->Get(local, at).ToLocalChecked();
				if (singleton->HasOwnProperty(local, key.As<v8::Name>()).FromMaybe(true)) continue;
				singleton->DefineOwnProperty(local, key.As<v8::Name>(), constructor->Get(local, key).ToLocalChecked(), v8::ReadOnly).Check();
			}
			class_index = jsb::classes[class_index].parent;
			if (class_index >= 0 && std::string(jsb::classes[class_index].name) == "Object") break;
		}
	}
	info.GetReturnValue().Set(wrapped);
}

v8::MaybeLocal<v8::Module> resolve_import(v8::Local<v8::Context>, v8::Local<v8::String> specifier, v8::Local<v8::FixedArray>, v8::Local<v8::Module> referrer) {
	Runtime* runtime = Runtime::existing();
	v8::Isolate* isolate = runtime->isolate;
	String name = string_from_js(isolate, specifier);
	if (name == "godot") return runtime->godot_module_local();
	ImportResolution resolved = runtime->resolve_specifier(name, runtime->path_of_module(referrer));
	String error = import_error_text(resolved);
	v8::Local<v8::Module> module;
	if (resolved.outcome != ImportOutcome::Script || !runtime->module_at(resolved.path, error).ToLocal(&module)) {
		isolate->ThrowException(v8::Exception::TypeError(string_to_js(isolate, String("import '") + name + String("': ") + error)));
		return {};
	}
	return module;
}

v8::MaybeLocal<v8::Value> godot_module_steps(v8::Local<v8::Context> context, v8::Local<v8::Module> module) {
	Runtime* runtime = Runtime::existing();
	v8::Isolate* isolate = runtime->isolate;
	v8::Local<v8::Object> namespace_local = runtime->namespace_object.Get(isolate);
	for (const v8::Global<v8::String>& name : runtime->godot_export_names) {
		v8::Local<v8::String> key = name.Get(isolate);
		v8::Local<v8::Value> value;
		if (!namespace_local->Get(context, key).ToLocal(&value)) return {};
		if (module->SetSyntheticModuleExport(isolate, key, value).IsNothing()) return {};
	}
	if (!runtime->layer_code_cache_to_write.is_empty()) runtime->layer_code_cache_frames_left = LAYER_CODE_CACHE_DELAY_FRAMES;
	return v8::Undefined(isolate);
}

v8::MaybeLocal<v8::Promise> import_dynamically(v8::Local<v8::Context> context, v8::Local<v8::Data>, v8::Local<v8::Value> resource_name, v8::Local<v8::String> specifier, v8::Local<v8::FixedArray>) {
	Runtime* runtime = Runtime::existing();
	v8::Isolate* isolate = runtime->isolate;
	v8::EscapableHandleScope scope(isolate);
	v8::Local<v8::Promise::Resolver> resolver = v8::Promise::Resolver::New(context).ToLocalChecked();
	String name = string_from_js(isolate, specifier);
	v8::Local<v8::Module> module;
	if (name == "godot") {
		module = runtime->godot_module_local();
	} else {
		String referrer = resource_name->IsString() ? string_from_js(isolate, resource_name) : String("res://");
		ImportResolution resolved = runtime->resolve_specifier(name, referrer);
		String error = import_error_text(resolved);
		if (resolved.outcome != ImportOutcome::Script || !runtime->module_at(resolved.path, error).ToLocal(&module)) {
			resolver->Reject(context, v8::Exception::TypeError(string_to_js(isolate, String("import('") + name + String("'): ") + error))).Check();
			return scope.Escape(resolver->GetPromise());
		}
	}
	v8::TryCatch caught(isolate);
	v8::Local<v8::Value> evaluated;
	if (module->GetStatus() == v8::Module::kUninstantiated && module->InstantiateModule(context, resolve_import).IsNothing()) {
		resolver->Reject(context, caught.HasCaught() ? caught.Exception() : v8::Exception::Error(string_to_js(isolate, String("import('") + name + String("') failed")))).Check();
		return scope.Escape(resolver->GetPromise());
	}
	if (runtime->inspector != nullptr) runtime->inspector->resume_scheduled_pause();
	if (!module->Evaluate(context).ToLocal(&evaluated)) {
		resolver->Reject(context, caught.HasCaught() ? caught.Exception() : v8::Exception::Error(string_to_js(isolate, String("import('") + name + String("') failed")))).Check();
		return scope.Escape(resolver->GetPromise());
	}
	v8::Local<v8::Value> arguments[2] = {evaluated, module->GetModuleNamespace()};
	v8::Local<v8::Value> chained;
	if (!runtime->namespace_after.Get(isolate)->Call(context, v8::Undefined(isolate), 2, arguments).ToLocal(&chained) || !chained->IsPromise()) return {};
	return scope.Escape(chained.As<v8::Promise>());
}

void initialize_import_meta(v8::Local<v8::Context> context, v8::Local<v8::Module> module, v8::Local<v8::Object> meta) {
	initialize_module_meta(context, meta, Runtime::existing()->path_of_module(module));
}

}

}
