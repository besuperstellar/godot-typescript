#include "type_stripper.h"

#include <cstring>

#include <godot_cpp/classes/file_access.hpp>
#include <godot_cpp/classes/time.hpp>
#include <godot_cpp/godot.hpp>
#include <godot_cpp/variant/utility_functions.hpp>

#include "inspector.h"
#include "runtime.h"

using godot::String;

namespace jsb {

namespace {

// amaro's glue (amaro.js, by generator/split-amaro.ts) asks require() for util's TextDecoder and TextEncoder
// (wasm-bindgen's strings) and node:buffer's Buffer.from (its inlined wasm, whose base64 the split emptied).
// Compiled in the stripper's context; returns amaro's transformSync.
constexpr const char* PRELUDE = R"((function (utf8_decode, utf8_encode, utf8_encode_into, wasm_bytes, glue) {
	class TextDecoder {
		decode(view) { return view === undefined ? '' : utf8_decode(view); }
	}
	class TextEncoder {
		encode(text) { return utf8_encode(text); }
		encodeInto(text, view) { return utf8_encode_into(text, view); }
	}
	const from = (text, encoding) => {
		if (text !== '' || encoding !== 'base64') throw new Error('amaro: Buffer.from serves only the emptied wasm literal');
		return wasm_bytes;
	};
	const modules = { util: { TextDecoder, TextEncoder }, 'node:buffer': { Buffer: { from } } };
	const require = (name) => {
		const found = modules[name];
		if (found === undefined) throw new Error(`amaro: no module '${name}'`);
		return found;
	};
	const module = { exports: {} };
	glue(module, module.exports, require);
	return module.exports.transformSync;
}))";

char* view_data(v8::Local<v8::ArrayBufferView> view) {
	return static_cast<char*>(view->Buffer()->Data()) + view->ByteOffset();
}

void utf8_decode(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Isolate* isolate = info.GetIsolate();
	if (!info[0]->IsArrayBufferView()) return info.GetReturnValue().Set(v8::String::Empty(isolate));
	v8::Local<v8::ArrayBufferView> view = info[0].As<v8::ArrayBufferView>();
	v8::Local<v8::String> text;
	if (!v8::String::NewFromUtf8(isolate, view_data(view), v8::NewStringType::kNormal, static_cast<int>(view->ByteLength())).ToLocal(&text)) return;
	info.GetReturnValue().Set(text);
}

void utf8_encode(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Isolate* isolate = info.GetIsolate();
	v8::Local<v8::String> text;
	if (!info[0]->ToString(isolate->GetCurrentContext()).ToLocal(&text)) return;
	size_t length = text->Utf8LengthV2(isolate);
	std::unique_ptr<v8::BackingStore> store = v8::ArrayBuffer::NewBackingStore(isolate, length);
	text->WriteUtf8V2(isolate, static_cast<char*>(store->Data()), length, v8::String::WriteFlags::kReplaceInvalidUtf8);
	v8::Local<v8::ArrayBuffer> buffer = v8::ArrayBuffer::New(isolate, std::move(store));
	info.GetReturnValue().Set(v8::Uint8Array::New(buffer, 0, length));
}

void utf8_encode_into(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Isolate* isolate = info.GetIsolate();
	v8::Local<v8::Context> context = isolate->GetCurrentContext();
	v8::Local<v8::String> text;
	if (!info[0]->ToString(context).ToLocal(&text)) return;
	if (!info[1]->IsArrayBufferView()) {
		isolate->ThrowException(v8::Exception::TypeError(v8::String::NewFromUtf8Literal(isolate, "encodeInto needs a Uint8Array")));
		return;
	}
	v8::Local<v8::ArrayBufferView> view = info[1].As<v8::ArrayBufferView>();
	size_t read = 0;
	size_t written = text->WriteUtf8V2(isolate, view_data(view), view->ByteLength(), v8::String::WriteFlags::kReplaceInvalidUtf8, &read);
	v8::Local<v8::Object> result = v8::Object::New(isolate);
	result->Set(context, v8::String::NewFromUtf8Literal(isolate, "read"), v8::Number::New(isolate, static_cast<double>(read))).Check();
	result->Set(context, v8::String::NewFromUtf8Literal(isolate, "written"), v8::Number::New(isolate, static_cast<double>(written))).Check();
	info.GetReturnValue().Set(result);
}

v8::Local<v8::Value> property(v8::Local<v8::Context> context, v8::Local<v8::Object> object, const char* name) {
	v8::Local<v8::Value> value;
	if (!object->Get(context, v8::String::NewFromUtf8(context->GetIsolate(), name).ToLocalChecked()).ToLocal(&value)) return v8::Undefined(context->GetIsolate());
	return value;
}

// amaro throws a plain object with message, startLine (from 1) and startColumn (from 0) for a file it refuses.
String refusal_text(v8::Isolate* isolate, v8::Local<v8::Context> context, v8::Local<v8::Value> thrown, const String& path) {
	if (thrown->IsObject()) {
		v8::Local<v8::Object> object = thrown.As<v8::Object>();
		v8::Local<v8::Value> line = property(context, object, "startLine");
		v8::Local<v8::Value> column = property(context, object, "startColumn");
		v8::Local<v8::Value> message = property(context, object, "message");
		if (line->IsNumber() && column->IsNumber() && message->IsString())
			return compile_error_text(path, static_cast<int64_t>(line.As<v8::Number>()->Value()), static_cast<int64_t>(column.As<v8::Number>()->Value()) + 1, string_from_js(isolate, message));
	}
	return path + String(": ") + string_from_js(isolate, thrown);
}

// Every call into amaro's context (loading it, and each strip) runs inside one: --inspect-brk's pause is V8's
// isolate-wide "break on the next call", and fired in a context the inspector does not know, V8 steps out through
// amaro's JavaScript and wasm until a call reaches the scripts' context.
struct ScheduledPauseSuspended {
	Inspector* inspector;
	explicit ScheduledPauseSuspended(Inspector* inspector) : inspector(inspector) {
		if (inspector != nullptr) inspector->suspend_scheduled_pause();
	}
	~ScheduledPauseSuspended() {
		if (inspector != nullptr) inspector->resume_scheduled_pause();
	}
};

}

String amaro_folder() {
	String library;
	godot::gdextension_interface::get_library_path(godot::gdextension_interface::library, library._native_ptr());
	return library.get_base_dir().get_base_dir().path_join("amaro");
}

TypeStripper::TypeStripper(Runtime* runtime) : runtime(runtime) {}

bool TypeStripper::load(String& error) {
	uint64_t started = godot::Time::get_singleton()->get_ticks_usec();
	String folder = amaro_folder();
	String glue_path = folder.path_join("amaro.js");
	String wasm_path = folder.path_join("amaro.wasm");
	for (const String& needed : {wasm_path, glue_path}) {
		if (godot::FileAccess::file_exists(needed)) continue;
		state = Failed{String("no type stripper: ") + needed + " is missing. An export strips TypeScript when it is made; a project gets amaro/ with the extension's release, and the editor then needs a restart."};
		error = std::get<Failed>(state).error;
		return false;
	}
	godot::PackedByteArray wasm = godot::FileAccess::get_file_as_bytes(wasm_path);
	String glue = godot::FileAccess::get_file_as_string(glue_path);
	v8::Isolate* isolate = runtime->isolate;
	v8::HandleScope scope(isolate);
	v8::Local<v8::Context> context = v8::Context::New(isolate);
	v8::Context::Scope entered(context);
	v8::TryCatch caught(isolate);
	auto failed = [&](const String& why) {
		state = Failed{String("the type stripper (") + folder + ") did not load: " + why};
		error = std::get<Failed>(state).error;
		return false;
	};
	auto caught_text = [&]() { return caught.HasCaught() ? string_from_js(isolate, caught.Exception()) : String("no exception"); };
	v8::ScriptOrigin glue_origin(string_to_js(isolate, glue_path));
	v8::ScriptCompiler::Source glue_source(string_to_js(isolate, glue), glue_origin);
	v8::Local<v8::String> parameters[3] = {v8::String::NewFromUtf8Literal(isolate, "module"), v8::String::NewFromUtf8Literal(isolate, "exports"), v8::String::NewFromUtf8Literal(isolate, "require")};
	v8::Local<v8::Function> glue_function;
	if (!v8::ScriptCompiler::CompileFunction(context, &glue_source, 3, parameters).ToLocal(&glue_function)) return failed(caught_text());
	v8::Local<v8::Script> prelude_script;
	v8::Local<v8::Value> prelude;
	if (!v8::Script::Compile(context, v8::String::NewFromUtf8(isolate, PRELUDE).ToLocalChecked()).ToLocal(&prelude_script) || !prelude_script->Run(context).ToLocal(&prelude) || !prelude->IsFunction()) return failed(caught_text());
	std::unique_ptr<v8::BackingStore> store = v8::ArrayBuffer::NewBackingStore(isolate, static_cast<size_t>(wasm.size()));
	std::memcpy(store->Data(), wasm.ptr(), static_cast<size_t>(wasm.size()));
	v8::Local<v8::ArrayBuffer> wasm_buffer = v8::ArrayBuffer::New(isolate, std::move(store));
	v8::Local<v8::Value> arguments[5] = {
		v8::Function::New(context, utf8_decode).ToLocalChecked(),
		v8::Function::New(context, utf8_encode).ToLocalChecked(),
		v8::Function::New(context, utf8_encode_into).ToLocalChecked(),
		v8::Uint8Array::New(wasm_buffer, 0, static_cast<size_t>(wasm.size())),
		glue_function,
	};
	v8::Local<v8::Value> transform;
	if (!prelude.As<v8::Function>()->Call(context, v8::Undefined(isolate), 5, arguments).ToLocal(&transform) || !transform->IsFunction()) return failed(caught_text());
	auto options_of = [&](const char* mode) {
		v8::Local<v8::Object> options = v8::Object::New(isolate);
		options->Set(context, v8::String::NewFromUtf8Literal(isolate, "mode"), v8::String::NewFromUtf8(isolate, mode).ToLocalChecked()).Check();
		return options;
	};
	Loaded loaded;
	loaded.context.Reset(isolate, context);
	loaded.transform.Reset(isolate, transform.As<v8::Function>());
	loaded.strip_only_options.Reset(isolate, options_of("strip-only"));
	loaded.transform_options.Reset(isolate, options_of("transform"));
	state = std::move(loaded);
	double milliseconds = static_cast<double>(godot::Time::get_singleton()->get_ticks_usec() - started) / 1000.0;
	godot::UtilityFunctions::print_verbose("TypeScript: type stripper loaded from ", folder, " in ", String::num(milliseconds, 2), " ms");
	return true;
}

bool TypeStripper::strip(const String& source, const String& path, StripMode mode, String& stripped, String& error) {
	if (Runtime::on_owning_thread() == nullptr) {
		error = path + String(": TypeScript is stripped on the main thread only");
		return false;
	}
	if (const Failed* failed = std::get_if<Failed>(&state)) {
		error = path + String(": ") + failed->error;
		return false;
	}
	ScheduledPauseSuspended suspended(runtime->inspector);
	String why;
	if (std::holds_alternative<NotLoaded>(state) && !load(why)) {
		error = path + String(": ") + why;
		return false;
	}
	const Loaded& loaded = std::get<Loaded>(state);
	v8::Isolate* isolate = runtime->isolate;
	v8::HandleScope scope(isolate);
	v8::Local<v8::Context> context = loaded.context.Get(isolate);
	v8::Context::Scope entered(context);
	v8::TryCatch caught(isolate);
	const v8::Global<v8::Object>& options = mode == StripMode::StripOnly ? loaded.strip_only_options : loaded.transform_options;
	v8::Local<v8::Value> arguments[2] = {string_to_js(isolate, source), options.Get(isolate)};
	v8::Local<v8::Value> result;
	if (!loaded.transform.Get(isolate)->Call(context, v8::Undefined(isolate), 2, arguments).ToLocal(&result)) {
		error = caught.HasCaught() ? refusal_text(isolate, context, caught.Exception(), path) : path + String(": the type stripper stopped without an error");
		return false;
	}
	v8::Local<v8::Value> code = result->IsObject() ? property(context, result.As<v8::Object>(), "code") : v8::Local<v8::Value>(v8::Undefined(isolate));
	if (!code->IsString()) {
		error = path + String(": the type stripper returned no code");
		return false;
	}
	stripped = string_from_js(isolate, code);
	return true;
}

}
