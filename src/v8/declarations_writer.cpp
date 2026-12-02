#include "declarations_writer.h"

#include <godot_cpp/classes/editor_file_system.hpp>
#include <godot_cpp/classes/editor_file_system_directory.hpp>
#include <godot_cpp/classes/editor_interface.hpp>
#include <godot_cpp/classes/resource_loader.hpp>

#include "declarations.h"
#include "language.h"
#include "runtime.h"

namespace godot {

namespace {

void list_modules(EditorFileSystemDirectory* directory, PackedStringArray& modules) {
	if (directory == nullptr) return;
	for (int32_t at = 0; at < directory->get_file_count(); ++at)
		if (is_project_module(directory->get_file_path(at))) modules.push_back(directory->get_file_path(at));
	for (int32_t at = 0; at < directory->get_subdir_count(); ++at) list_modules(directory->get_subdir(at), modules);
}

bool needs_evaluating(const String& path) {
	DeclarationsLookup lookup = look_up_declarations(path);
	return lookup.source != DeclarationsSource::compiled && lookup.source != DeclarationsSource::file;
}

}

bool is_project_module(const String& path) {
	return jsb::script_file_kind(path) == jsb::ScriptFileKind::TypeScript;
}

DeclarationsCompletion complete_declarations() {
	DeclarationsCompletion completion;
	EditorInterface* editor = EditorInterface::get_singleton();
	if (editor != nullptr && editor->get_resource_filesystem() != nullptr) list_modules(editor->get_resource_filesystem()->get_filesystem(), completion.modules);
	completion.modules.sort();
	set_project_modules(completion.modules);
	PackedStringArray evaluated;
	for (const String& path : completion.modules)
		if (!is_expected_to_fail(path) && needs_evaluating(path)) evaluated.push_back(path);
	// A project with no module to evaluate (a game without scripts in the language) doesn't start V8 for its export.
	if (evaluated.is_empty()) return completion;
	jsb::Runtime* rt = jsb::Runtime::get();
	if (rt == nullptr) {
		completion.failures.push_back("the JavaScript runtime has shut down");
		return completion;
	}
	v8::Isolate* isolate = rt->isolate;
	v8::HandleScope scope(isolate);
	v8::Local<v8::Context> local = rt->local_context();
	v8::Local<v8::Function> import_function = v8::Script::Compile(local, v8::String::NewFromUtf8Literal(isolate, "(path) => import(path)")).ToLocalChecked()->Run(local).ToLocalChecked().As<v8::Function>();
	for (const String& path : evaluated) {
		v8::TryCatch caught(isolate);
		v8::Local<v8::Value> argument = jsb::string_to_js(isolate, path);
		v8::Local<v8::Value> imported;
		String failure;
		if (!import_function->Call(local, v8::Undefined(isolate), 1, &argument).ToLocal(&imported) || !imported->IsPromise()) {
			failure = caught.HasCaught() ? rt->exception_text(caught) : String("import() gave no promise");
		} else {
			// The frame loop doesn't run meanwhile: one checkpoint settles a module graph without top-level await.
			isolate->PerformMicrotaskCheckpoint();
			v8::Local<v8::Promise> promise = imported.As<v8::Promise>();
			if (promise->State() == v8::Promise::kRejected) {
				promise->MarkAsHandled();
				rt->forget_rejection(promise);
				failure = rt->value_text(promise->Result());
			} else if (promise->State() == v8::Promise::kPending) {
				failure = "its evaluation did not settle in one microtask checkpoint (top-level await): list it in typescript/modules/expected_to_fail";
			} else {
				put_evaluated_module(path);
				v8::Local<v8::Value> exported;
				v8::Local<v8::Value> prototype;
				bool is_script_class = promise->Result()->IsObject() && promise->Result().As<v8::Object>()->Get(local, v8::String::NewFromUtf8Literal(isolate, "default")).ToLocal(&exported) && exported->IsFunction() &&
						exported.As<v8::Object>()->Get(local, v8::String::NewFromUtf8Literal(isolate, "prototype")).ToLocal(&prototype) && prototype->IsObject() && rt->native_base_of(prototype.As<v8::Object>()) >= 0;
				if (!is_script_class) continue;
				Ref<TypeScript> script = ResourceLoader::get_singleton()->load(path);
				if (script.is_null()) failure = "it did not load as a script";
				else {
					script->ensure();
					if (!script->valid) failure = script->error;
				}
			}
		}
		if (failure.is_empty()) continue;
		failure = failure.trim_prefix(path + String(": "));
		put_failed_declarations(path, failure);
		completion.failures.push_back(path + String(": ") + failure);
	}
	return completion;
}

}
