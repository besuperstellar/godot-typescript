#pragma once

#include <string_view>
#include <vector>

#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/string.hpp>
#include <v8.h>

#include "import_closure.h"
#include "module_settings.h"

// Native worker isolates: each Worker runs a .worker.ts entry module and its static import closure on a dedicated
// pthread with an isolated V8 heap, communicating with the main thread via structured-cloned messages.
namespace jsb {

class Runtime;

// Resolves non-type static imports in stripped `javascript` at `path` for godot::worker_closure.
std::vector<godot::WorkerModuleImport> worker_module_imports(std::string_view javascript, const godot::String& path, const ModuleSettings& settings);

// Main-thread callbacks bound for src/js/workers.js:
// - start_worker (G.$worker_start(url) -> id): validates and strips the .worker.ts closure (or reads pre-stripped
//   export files) and spawns its thread; throws if `url` is not an existing .worker.ts, if the closure imports
//   "godot" or another .worker.ts, or if thread creation fails.
// - post_to_worker (G.$worker_post(id, message, transfer)): structured-clones `message` and transfers `ArrayBuffer`s
//   to worker `id`, throwing DataCloneError on unclonable or invalid inputs.
// - terminate_worker (G.$worker_terminate(id)): calls TerminateExecution, joins the worker thread, and drops queued
//   outbox events.
void start_worker(const v8::FunctionCallbackInfo<v8::Value>& info);
void post_to_worker(const v8::FunctionCallbackInfo<v8::Value>& info);
void terminate_worker(const v8::FunctionCallbackInfo<v8::Value>& info);

// Called each Runtime::frame before the microtask checkpoint to dispatch queued worker messages and errors to
// G.$worker_message, G.$worker_error, and G.$worker_closed.
void deliver_worker_events(Runtime& runtime);
// Stops and joins every running worker during Runtime::shut_down before tearing down bindings and the main isolate.
void terminate_all_workers();
// Returns runtime_statistics().workers: current `active`, `active_sockets`, `shared_regions`, `open_region_mappings`,
// and `pending_events`, plus cumulative `started`, `terminated`, `errors`, and `socket_polls`.
godot::Dictionary worker_statistics();

// Populates `import.meta.url` and `import.meta.resolve` for module `path` on either the main isolate or a worker isolate.
void initialize_module_meta(v8::Local<v8::Context> context, v8::Local<v8::Object> meta, const godot::String& path);

}
