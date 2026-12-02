#include <atomic>
#include <cmath>
#include <memory>
#include <new>
#include <type_traits>
#include <vector>

#include <godot_cpp/classes/script.hpp>
#include <godot_cpp/core/object.hpp>

#include "runtime.h"

using godot::Variant;

namespace jsb {

namespace {

int callable_token = 0;
std::atomic<int64_t> function_callables_alive{0};

struct FunctionCallable {
	v8::Global<v8::Function> function;
	uint32_t hash = 0;
};

void function_callable_call(void* userdata, const GDExtensionConstVariantPtr* arguments, GDExtensionInt count, GDExtensionVariantPtr result, GDExtensionCallError* error) {
	Runtime* runtime = Runtime::on_owning_thread();
	error->error = GDEXTENSION_CALL_OK;
	if (runtime == nullptr) {
		error->error = GDEXTENSION_CALL_ERROR_INVALID_METHOD;
		return;
	}
	v8::Isolate* isolate = runtime->isolate;
	v8::HandleScope scope(isolate);
	FunctionCallable* callable = static_cast<FunctionCallable*>(userdata);
	v8::Local<v8::Value> values[16];
	std::vector<v8::Local<v8::Value>> many;
	v8::Local<v8::Value>* argv = values;
	if (count > 16) {
		many.resize(static_cast<size_t>(count));
		argv = many.data();
	}
	for (GDExtensionInt at = 0; at < count; ++at) argv[at] = to_js(*static_cast<const Variant*>(arguments[at]));
	v8::TryCatch caught(isolate);
	runtime->mark_engine_boundary(caught);
	v8::Local<v8::Value> returned;
	if (!callable->function.Get(isolate)->Call(runtime->local_context(), v8::Undefined(isolate), static_cast<int>(count), argv).ToLocal(&returned)) {
		runtime->report(caught, "a function called through a Callable");
		return;
	}
	set_result(result, returned);
}

void function_callable_free(void* userdata) {
	function_callables_alive.fetch_sub(1, std::memory_order_relaxed);
	delete static_cast<FunctionCallable*>(userdata);
}

uint32_t function_callable_hash(void* userdata) {
	return static_cast<FunctionCallable*>(userdata)->hash;
}

GDExtensionBool function_callable_equal(void* a, void* b) {
	return static_cast<FunctionCallable*>(a)->function == static_cast<FunctionCallable*>(b)->function;
}

GDExtensionBool function_callable_less(void* a, void* b) {
	return a < b;
}

struct NativeCallable {
	godot::Callable callable;
	v8::Global<v8::Function> function;
};

void native_callable_collected(const v8::WeakCallbackInfo<NativeCallable>& info) {
	NativeCallable* native = info.GetParameter();
	native->function.Reset();
	delete native;
}

void call_native_callable(const v8::FunctionCallbackInfo<v8::Value>& info) {
	NativeCallable* native = static_cast<NativeCallable*>(info.Data().As<v8::External>()->Value());
	godot::Array arguments;
	for (int at = 0; at < info.Length(); ++at) arguments.push_back(to_variant(info[at]));
	info.GetReturnValue().Set(to_js(native->callable.callv(arguments)));
}

template <typename T>
v8::Local<v8::Value> construct_value(Runtime* runtime, Variant::Type type, std::initializer_list<double> numbers) {
	v8::Isolate* isolate = runtime->isolate;
	v8::Local<v8::Value> arguments[16];
	int count = 0;
	for (double number : numbers) arguments[count++] = v8::Number::New(isolate, number);
	return runtime->value_constructors[type].Get(isolate)->NewInstance(runtime->local_context(), count, arguments).ToLocalChecked();
}

double field(v8::Local<v8::Object> object, const char* name) {
	Runtime* runtime = Runtime::existing();
	v8::Isolate* isolate = runtime->isolate;
	v8::Local<v8::Value> value;
	if (!object->Get(runtime->local_context(), v8::String::NewFromUtf8(isolate, name).ToLocalChecked()).ToLocal(&value)) return 0.0;
	return value->NumberValue(runtime->local_context()).FromMaybe(0.0);
}

template <typename Packed, typename Element, typename TypedArray>
v8::Local<v8::Value> packed_to_js(v8::Isolate* isolate, const Packed& packed) {
	size_t count = static_cast<size_t>(packed.size());
	v8::Local<v8::ArrayBuffer> buffer = v8::ArrayBuffer::New(isolate, count * sizeof(Element));
	if (count > 0) memcpy(buffer->Data(), packed.ptr(), count * sizeof(Element));
	return TypedArray::New(buffer, 0, count);
}

template <typename Packed, typename Element>
Packed packed_from_typed(v8::Local<v8::Value> value) {
	Packed packed;
	if (value->IsArrayBufferView()) {
		v8::Local<v8::ArrayBufferView> view = value.As<v8::ArrayBufferView>();
		size_t count = view->ByteLength() / sizeof(Element);
		packed.resize(static_cast<int64_t>(count));
		if (count > 0) view->CopyContents(packed.ptrw(), count * sizeof(Element));
		return packed;
	}
	if (value->IsArray()) {
		Runtime* runtime = Runtime::existing();
		v8::Local<v8::Array> array = value.As<v8::Array>();
		packed.resize(array->Length());
		for (uint32_t at = 0; at < array->Length(); ++at) {
			v8::Local<v8::Value> element = array->Get(runtime->local_context(), at).ToLocalChecked();
			packed.set(at, static_cast<Element>(element->NumberValue(runtime->local_context()).FromMaybe(0.0)));
		}
	}
	return packed;
}

v8::Local<v8::Value> array_to_js(const godot::Array& array) {
	Runtime* runtime = Runtime::existing();
	v8::Local<v8::Array> out = v8::Array::New(runtime->isolate, static_cast<int>(array.size()));
	for (int64_t at = 0; at < array.size(); ++at) out->Set(runtime->local_context(), static_cast<uint32_t>(at), to_js(array[at])).Check();
	return out;
}

v8::Local<v8::Value> dictionary_to_js(const godot::Dictionary& dictionary) {
	Runtime* runtime = Runtime::existing();
	v8::Isolate* isolate = runtime->isolate;
	v8::Local<v8::Context> local = runtime->local_context();
	godot::Array keys = dictionary.keys();
	bool string_keys = true;
	for (int64_t at = 0; at < keys.size(); ++at) {
		Variant::Type type = keys[at].get_type();
		if (type != Variant::STRING && type != Variant::STRING_NAME) string_keys = false;
	}
	if (string_keys) {
		v8::Local<v8::Object> out = v8::Object::New(isolate);
		for (int64_t at = 0; at < keys.size(); ++at) out->Set(local, string_to_js(isolate, keys[at]), to_js(dictionary[keys[at]])).Check();
		return out;
	}
	v8::Local<v8::Map> out = v8::Map::New(isolate);
	for (int64_t at = 0; at < keys.size(); ++at) out = out->Set(local, to_js(keys[at]), to_js(dictionary[keys[at]])).ToLocalChecked();
	return out;
}

template <typename Packed, typename Element>
v8::Local<v8::Value> packed_values_to_js(const Packed& packed) {
	Runtime* runtime = Runtime::existing();
	v8::Local<v8::Array> out = v8::Array::New(runtime->isolate, static_cast<int>(packed.size()));
	for (int64_t at = 0; at < packed.size(); ++at) out->Set(runtime->local_context(), static_cast<uint32_t>(at), to_js(Variant(packed[at]))).Check();
	return out;
}

template <typename Packed>
Packed packed_values_from_js(v8::Local<v8::Value> value) {
	Packed packed;
	if (!value->IsArray()) return packed;
	Runtime* runtime = Runtime::existing();
	v8::Local<v8::Array> array = value.As<v8::Array>();
	for (uint32_t at = 0; at < array->Length(); ++at) packed.push_back(to_variant(array->Get(runtime->local_context(), at).ToLocalChecked()));
	return packed;
}

void call_error(v8::Isolate* isolate, const GDExtensionCallError& error) {
	switch (error.error) {
		case GDEXTENSION_CALL_OK: return;
		case GDEXTENSION_CALL_ERROR_INVALID_METHOD: return throw_type_error(isolate, "no such method");
		case GDEXTENSION_CALL_ERROR_INVALID_ARGUMENT: return throw_type_error(isolate, "an argument has the wrong type");
		case GDEXTENSION_CALL_ERROR_TOO_MANY_ARGUMENTS: return throw_type_error(isolate, "too many arguments");
		case GDEXTENSION_CALL_ERROR_TOO_FEW_ARGUMENTS: return throw_type_error(isolate, "too few arguments");
		default: return throw_type_error(isolate, "the call failed");
	}
}

// Up to STACK_COUNT arguments live on the stack, so a call allocates nothing. Each Variant is built in place: a
// godot-cpp Variant move swaps its bytes one at a time and destroys the temporary through the engine.
struct VariantArguments {
	static constexpr int STACK_COUNT = 8;
	int count = 0;
	// Name arguments point at a cached Variant, and their slots in values hold nothing.
	uint32_t borrowed = 0;
	Variant* values = nullptr;
	GDExtensionConstVariantPtr* pointers = nullptr;
	alignas(Variant) unsigned char stack_values[STACK_COUNT * sizeof(Variant)];
	GDExtensionConstVariantPtr stack_pointers[STACK_COUNT];
	std::unique_ptr<unsigned char[]> heap_values;
	std::unique_ptr<GDExtensionConstVariantPtr[]> heap_pointers;

	explicit VariantArguments(const v8::FunctionCallbackInfo<v8::Value>& info, uint8_t string_name_arguments = 0) : count(info.Length()) {
		if (count <= STACK_COUNT) {
			values = reinterpret_cast<Variant*>(stack_values);
			pointers = stack_pointers;
		} else {
			heap_values.reset(new unsigned char[static_cast<size_t>(count) * sizeof(Variant)]);
			heap_pointers.reset(new GDExtensionConstVariantPtr[static_cast<size_t>(count)]);
			values = reinterpret_cast<Variant*>(heap_values.get());
			pointers = heap_pointers.get();
		}
		for (int at = 0; at < count; ++at) {
			if (at < 8 && (string_name_arguments & (1u << at)) != 0 && info[at]->IsString()) {
				pointers[at] = cached_string_name_variant(info[at].As<v8::String>())._native_ptr();
				borrowed |= 1u << at;
				continue;
			}
			new (&values[at]) Variant(to_variant(info[at]));
			pointers[at] = values[at]._native_ptr();
		}
	}

	~VariantArguments() {
		for (int at = 0; at < count; ++at)
			if (at >= 8 || (borrowed & (1u << at)) == 0) values[at].~Variant();
	}

	VariantArguments(const VariantArguments&) = delete;
	VariantArguments& operator=(const VariantArguments&) = delete;
};

// GDScript's words for the same mistake, with the base's script named as GDScript names it.
void throw_nonexistent_function(v8::Isolate* isolate, GDExtensionObjectPtr self, v8::Local<v8::String> method) {
	godot::Object* object = godot::internal::get_object_instance_binding(self);
	godot::String base = object->get_class();
	godot::Ref<godot::Script> script = object->get_script();
	if (script.is_valid()) {
		godot::String script_name = godot::String(script->get_global_name());
		if (script_name.is_empty()) script_name = script->get_path().get_file();
		if (!script_name.is_empty()) base += " (" + script_name + ")";
	}
	godot::String message = "Invalid call. Nonexistent function '" + cached_string(method) + "' in base '" + base + "'.";
	throw_type_error(isolate, message.utf8().get_data());
}

void method_call(const v8::FunctionCallbackInfo<v8::Value>& info, GDExtensionObjectPtr self) {
	const MethodData* data = method_data(info);
	VariantArguments arguments(info, data->string_name_arguments);
	Variant result;
	GDExtensionCallError error = {GDEXTENSION_CALL_OK, 0, 0};
	godot::gdextension_interface::object_method_bind_call(data->bind, self, arguments.pointers, info.Length(), result._native_ptr(), &error);
	if (error.error == GDEXTENSION_CALL_ERROR_INVALID_METHOD && self != nullptr && info.Length() > 0 && info[0]->IsString())
		return throw_nonexistent_function(info.GetIsolate(), self, info[0].As<v8::String>());
	if (error.error != GDEXTENSION_CALL_OK) return call_error(info.GetIsolate(), error);
	info.GetReturnValue().Set(to_js(result));
}

template <typename Result>
void utility_call(const v8::FunctionCallbackInfo<v8::Value>& info) {
	VariantArguments arguments(info);
	Result result;
	method_data(info)->utility(&result, reinterpret_cast<const GDExtensionConstTypePtr*>(arguments.pointers), info.Length());
	if constexpr (std::is_same_v<Result, godot::String>) info.GetReturnValue().Set(string_to_js(info.GetIsolate(), result));
	if constexpr (std::is_same_v<Result, Variant>) info.GetReturnValue().Set(to_js(result));
}

}

godot::Callable callable_from_function(v8::Local<v8::Function> function) {
	Runtime* runtime = Runtime::existing();
	FunctionCallable* userdata = new FunctionCallable();
	function_callables_alive.fetch_add(1, std::memory_order_relaxed);
	userdata->function.Reset(runtime->isolate, function);
	userdata->hash = static_cast<uint32_t>(function->GetIdentityHash());
	GDExtensionCallableCustomInfo2 info = {};
	info.callable_userdata = userdata;
	info.token = &callable_token;
	info.object_id = 0;
	info.call_func = function_callable_call;
	info.free_func = function_callable_free;
	info.hash_func = function_callable_hash;
	info.equal_func = function_callable_equal;
	info.less_than_func = function_callable_less;
	godot::Callable callable;
	godot::gdextension_interface::callable_custom_create2(callable._native_ptr(), &info);
	return callable;
}

int64_t function_callable_count() {
	return function_callables_alive.load(std::memory_order_relaxed);
}

v8::Local<v8::Value> to_js(const Variant& value) {
	Runtime* runtime = Runtime::existing();
	v8::Isolate* isolate = runtime->isolate;
	switch (value.get_type()) {
		case Variant::NIL: return v8::Null(isolate);
		case Variant::BOOL: return v8::Boolean::New(isolate, static_cast<bool>(value));
		case Variant::INT: {
			int64_t integer = value;
			if (integer > 9007199254740991LL || integer < -9007199254740991LL) return v8::BigInt::New(isolate, integer);
			return v8::Number::New(isolate, static_cast<double>(integer));
		}
		case Variant::FLOAT: return v8::Number::New(isolate, static_cast<double>(value));
		case Variant::STRING:
		case Variant::STRING_NAME:
		case Variant::NODE_PATH: return string_to_js(isolate, value.stringify());
		case Variant::VECTOR2: { godot::Vector2 v = value; return construct_value<godot::Vector2>(runtime, Variant::VECTOR2, {v.x, v.y}); }
		case Variant::VECTOR2I: { godot::Vector2i v = value; return construct_value<godot::Vector2i>(runtime, Variant::VECTOR2I, {double(v.x), double(v.y)}); }
		case Variant::RECT2: { godot::Rect2 v = value; return construct_value<godot::Rect2>(runtime, Variant::RECT2, {v.position.x, v.position.y, v.size.x, v.size.y}); }
		case Variant::RECT2I: { godot::Rect2i v = value; return construct_value<godot::Rect2i>(runtime, Variant::RECT2I, {double(v.position.x), double(v.position.y), double(v.size.x), double(v.size.y)}); }
		case Variant::VECTOR3: { godot::Vector3 v = value; return construct_value<godot::Vector3>(runtime, Variant::VECTOR3, {v.x, v.y, v.z}); }
		case Variant::VECTOR3I: { godot::Vector3i v = value; return construct_value<godot::Vector3i>(runtime, Variant::VECTOR3I, {double(v.x), double(v.y), double(v.z)}); }
		case Variant::TRANSFORM2D: { godot::Transform2D t = value; return construct_value<godot::Transform2D>(runtime, Variant::TRANSFORM2D, {t.columns[0].x, t.columns[0].y, t.columns[1].x, t.columns[1].y, t.columns[2].x, t.columns[2].y}); }
		case Variant::VECTOR4: { godot::Vector4 v = value; return construct_value<godot::Vector4>(runtime, Variant::VECTOR4, {v.x, v.y, v.z, v.w}); }
		case Variant::VECTOR4I: { godot::Vector4i v = value; return construct_value<godot::Vector4i>(runtime, Variant::VECTOR4I, {double(v.x), double(v.y), double(v.z), double(v.w)}); }
		case Variant::PLANE: { godot::Plane p = value; return construct_value<godot::Plane>(runtime, Variant::PLANE, {p.normal.x, p.normal.y, p.normal.z, p.d}); }
		case Variant::QUATERNION: { godot::Quaternion q = value; return construct_value<godot::Quaternion>(runtime, Variant::QUATERNION, {q.x, q.y, q.z, q.w}); }
		case Variant::AABB: { godot::AABB b = value; return construct_value<godot::AABB>(runtime, Variant::AABB, {b.position.x, b.position.y, b.position.z, b.size.x, b.size.y, b.size.z}); }
		case Variant::BASIS: { godot::Basis b = value; return construct_value<godot::Basis>(runtime, Variant::BASIS, {b.rows[0].x, b.rows[0].y, b.rows[0].z, b.rows[1].x, b.rows[1].y, b.rows[1].z, b.rows[2].x, b.rows[2].y, b.rows[2].z}); }
		case Variant::TRANSFORM3D: { godot::Transform3D t = value; const godot::Basis& b = t.basis; return construct_value<godot::Transform3D>(runtime, Variant::TRANSFORM3D, {b.rows[0].x, b.rows[0].y, b.rows[0].z, b.rows[1].x, b.rows[1].y, b.rows[1].z, b.rows[2].x, b.rows[2].y, b.rows[2].z, t.origin.x, t.origin.y, t.origin.z}); }
		case Variant::PROJECTION: { godot::Projection p = value; return construct_value<godot::Projection>(runtime, Variant::PROJECTION, {p.columns[0].x, p.columns[0].y, p.columns[0].z, p.columns[0].w, p.columns[1].x, p.columns[1].y, p.columns[1].z, p.columns[1].w, p.columns[2].x, p.columns[2].y, p.columns[2].z, p.columns[2].w, p.columns[3].x, p.columns[3].y, p.columns[3].z, p.columns[3].w}); }
		case Variant::COLOR: { godot::Color c = value; return construct_value<godot::Color>(runtime, Variant::COLOR, {c.r, c.g, c.b, c.a}); }
		case Variant::RID: { godot::RID rid = value; return construct_value<godot::RID>(runtime, Variant::RID, {static_cast<double>(rid.get_id())}); }
		case Variant::OBJECT: {
			godot::Object* object = value;
			return object == nullptr ? v8::Local<v8::Value>(v8::Null(isolate)) : runtime->wrap(object->_owner, false);
		}
		case Variant::CALLABLE: {
			godot::Callable callable = value;
			void* userdata = godot::gdextension_interface::callable_custom_get_userdata(callable._native_ptr(), &callable_token);
			if (userdata != nullptr) return static_cast<FunctionCallable*>(userdata)->function.Get(isolate);
			NativeCallable* native = new NativeCallable{callable, {}};
			v8::Local<v8::Function> function = v8::Function::New(runtime->local_context(), call_native_callable, v8::External::New(isolate, native)).ToLocalChecked();
			native->function.Reset(isolate, function);
			native->function.SetWeak(native, native_callable_collected, v8::WeakCallbackType::kParameter);
			return function;
		}
		case Variant::DICTIONARY: return dictionary_to_js(value);
		case Variant::ARRAY: return array_to_js(value);
		case Variant::PACKED_BYTE_ARRAY: return packed_to_js<godot::PackedByteArray, uint8_t, v8::Uint8Array>(isolate, value);
		case Variant::PACKED_INT32_ARRAY: return packed_to_js<godot::PackedInt32Array, int32_t, v8::Int32Array>(isolate, value);
		case Variant::PACKED_INT64_ARRAY: return packed_to_js<godot::PackedInt64Array, int64_t, v8::BigInt64Array>(isolate, value);
		case Variant::PACKED_FLOAT32_ARRAY: return packed_to_js<godot::PackedFloat32Array, float, v8::Float32Array>(isolate, value);
		case Variant::PACKED_FLOAT64_ARRAY: return packed_to_js<godot::PackedFloat64Array, double, v8::Float64Array>(isolate, value);
		case Variant::PACKED_STRING_ARRAY: return packed_values_to_js<godot::PackedStringArray, godot::String>(value);
		case Variant::PACKED_VECTOR2_ARRAY: return packed_values_to_js<godot::PackedVector2Array, godot::Vector2>(value);
		case Variant::PACKED_VECTOR3_ARRAY: return packed_values_to_js<godot::PackedVector3Array, godot::Vector3>(value);
		case Variant::PACKED_VECTOR4_ARRAY: return packed_values_to_js<godot::PackedVector4Array, godot::Vector4>(value);
		case Variant::PACKED_COLOR_ARRAY: return packed_values_to_js<godot::PackedColorArray, godot::Color>(value);
		default: return string_to_js(isolate, value.stringify());
	}
}

void set_result(GDExtensionVariantPtr result, v8::Local<v8::Value> value) {
	Variant* out = static_cast<Variant*>(result);
	out->~Variant();
	new (out) Variant(to_variant(value));
}

// The kinds below exclude each other, so the order only decides how many checks a value pays (each IsXxx is a call
// into V8): numbers first, then objects, where an engine object pays six checks in place of fourteen.
Variant to_variant(v8::Local<v8::Value> value) {
	if (value->IsNumber()) {
		double number = value.As<v8::Number>()->Value();
		if (std::floor(number) == number && std::fabs(number) < 9007199254740992.0) return Variant(static_cast<int64_t>(number));
		return Variant(number);
	}
	Runtime* runtime = Runtime::existing();
	v8::Isolate* isolate = runtime->isolate;
	if (!value->IsObject()) {
		if (value->IsString()) return Variant(string_from_js(isolate, value));
		if (value->IsBoolean()) return Variant(value->BooleanValue(isolate));
		if (value->IsBigInt()) return Variant(value.As<v8::BigInt>()->Int64Value());
		return Variant();
	}
	if (value->IsFunction()) return Variant(callable_from_function(value.As<v8::Function>()));
	if (value->IsArray()) return Variant(to_array(value));
	if (value->IsArrayBufferView()) {
		if (value->IsUint8Array()) return Variant(to_PackedByteArray(value));
		if (value->IsInt32Array()) return Variant(to_PackedInt32Array(value));
		if (value->IsBigInt64Array()) return Variant(to_PackedInt64Array(value));
		if (value->IsFloat32Array()) return Variant(to_PackedFloat32Array(value));
		if (value->IsFloat64Array()) return Variant(to_PackedFloat64Array(value));
	}
	if (value->IsMap()) return Variant(to_dictionary(value));
	v8::Local<v8::Object> object = value.As<v8::Object>();
	if (object->InternalFieldCount() > 0) {
		GDExtensionObjectPtr owner = object->GetAlignedPointerFromInternalField(0);
		if (owner == nullptr) return Variant();
		static GDExtensionVariantFromTypeConstructorFunc from_object = godot::gdextension_interface::get_variant_from_type_constructor(GDEXTENSION_VARIANT_TYPE_OBJECT);
		Variant out;
		from_object(out._native_ptr(), &owner);
		return out;
	}
	v8::Local<v8::Value> prototype = object->GetPrototypeV2();
	if (prototype->IsObject()) {
		auto found = runtime->value_prototypes.find(prototype.As<v8::Object>()->GetIdentityHash());
		if (found != runtime->value_prototypes.end() && found->second.first == prototype) {
			switch (found->second.second) {
				case Variant::VECTOR2: return Variant(godot::Vector2(field(object, "x"), field(object, "y")));
				case Variant::VECTOR2I: return Variant(godot::Vector2i(field(object, "x"), field(object, "y")));
				case Variant::RECT2: return Variant(godot::Rect2(field(object, "x"), field(object, "y"), field(object, "width"), field(object, "height")));
				case Variant::RECT2I: return Variant(godot::Rect2i(field(object, "x"), field(object, "y"), field(object, "width"), field(object, "height")));
				case Variant::VECTOR3: return Variant(godot::Vector3(field(object, "x"), field(object, "y"), field(object, "z")));
				case Variant::VECTOR3I: return Variant(godot::Vector3i(field(object, "x"), field(object, "y"), field(object, "z")));
				case Variant::TRANSFORM2D: return Variant(godot::Transform2D(godot::Vector2(field(object, "xx"), field(object, "xy")), godot::Vector2(field(object, "yx"), field(object, "yy")), godot::Vector2(field(object, "ox"), field(object, "oy"))));
				case Variant::VECTOR4: return Variant(godot::Vector4(field(object, "x"), field(object, "y"), field(object, "z"), field(object, "w")));
				case Variant::VECTOR4I: return Variant(godot::Vector4i(field(object, "x"), field(object, "y"), field(object, "z"), field(object, "w")));
				case Variant::PLANE: return Variant(godot::Plane(field(object, "x"), field(object, "y"), field(object, "z"), field(object, "d")));
				case Variant::QUATERNION: return Variant(godot::Quaternion(field(object, "x"), field(object, "y"), field(object, "z"), field(object, "w")));
				case Variant::AABB: return Variant(godot::AABB(godot::Vector3(field(object, "x"), field(object, "y"), field(object, "z")), godot::Vector3(field(object, "width"), field(object, "height"), field(object, "depth"))));
				case Variant::BASIS: return Variant(godot::Basis(field(object, "xx"), field(object, "xy"), field(object, "xz"), field(object, "yx"), field(object, "yy"), field(object, "yz"), field(object, "zx"), field(object, "zy"), field(object, "zz")));
				case Variant::TRANSFORM3D: return Variant(godot::Transform3D(godot::Basis(field(object, "xx"), field(object, "xy"), field(object, "xz"), field(object, "yx"), field(object, "yy"), field(object, "yz"), field(object, "zx"), field(object, "zy"), field(object, "zz")), godot::Vector3(field(object, "ox"), field(object, "oy"), field(object, "oz"))));
				case Variant::COLOR: return Variant(godot::Color(field(object, "r"), field(object, "g"), field(object, "b"), field(object, "a")));
				case Variant::RID: return Variant(to_rid(value));
				default: break;
			}
		}
	}
	return Variant(to_dictionary(value));
}

godot::Array to_array(v8::Local<v8::Value> value) {
	godot::Array out;
	if (!value->IsArray()) return out;
	Runtime* runtime = Runtime::existing();
	v8::Local<v8::Array> array = value.As<v8::Array>();
	out.resize(array->Length());
	for (uint32_t at = 0; at < array->Length(); ++at) out[at] = to_variant(array->Get(runtime->local_context(), at).ToLocalChecked());
	return out;
}

godot::Array to_typed_array(v8::Local<v8::Value> value, Variant::Type type, const char* class_name) {
	godot::Array out;
	out.set_typed(type, godot::StringName(class_name), Variant());
	godot::Array plain = to_array(value);
	for (int64_t at = 0; at < plain.size(); ++at) out.push_back(plain[at]);
	return out;
}

godot::Dictionary to_dictionary(v8::Local<v8::Value> value) {
	godot::Dictionary out;
	Runtime* runtime = Runtime::existing();
	v8::Local<v8::Context> local = runtime->local_context();
	if (value->IsMap()) {
		v8::Local<v8::Array> pairs = value.As<v8::Map>()->AsArray();
		for (uint32_t at = 0; at + 1 < pairs->Length(); at += 2) out[to_variant(pairs->Get(local, at).ToLocalChecked())] = to_variant(pairs->Get(local, at + 1).ToLocalChecked());
		return out;
	}
	if (!value->IsObject()) return out;
	v8::Local<v8::Object> object = value.As<v8::Object>();
	v8::Local<v8::Array> keys = object->GetOwnPropertyNames(local).ToLocalChecked();
	for (uint32_t at = 0; at < keys->Length(); ++at) {
		v8::Local<v8::Value> key = keys->Get(local, at).ToLocalChecked();
		out[string_from_js(runtime->isolate, key)] = to_variant(object->Get(local, key).ToLocalChecked());
	}
	return out;
}

godot::Callable to_callable(v8::Local<v8::Value> value) {
	if (value->IsFunction()) return callable_from_function(value.As<v8::Function>());
	return godot::Callable();
}

godot::RID to_rid(v8::Local<v8::Value> value) {
	godot::RID rid;
	int64_t id = 0;
	if (value->IsObject()) id = static_cast<int64_t>(field(value.As<v8::Object>(), "id"));
	else if (value->IsNumber()) id = static_cast<int64_t>(value.As<v8::Number>()->Value());
	memcpy(static_cast<void*>(&rid), &id, sizeof(id));
	return rid;
}

godot::PackedByteArray to_PackedByteArray(v8::Local<v8::Value> value) { return packed_from_typed<godot::PackedByteArray, uint8_t>(value); }
godot::PackedInt32Array to_PackedInt32Array(v8::Local<v8::Value> value) { return packed_from_typed<godot::PackedInt32Array, int32_t>(value); }
godot::PackedFloat32Array to_PackedFloat32Array(v8::Local<v8::Value> value) { return packed_from_typed<godot::PackedFloat32Array, float>(value); }
godot::PackedFloat64Array to_PackedFloat64Array(v8::Local<v8::Value> value) { return packed_from_typed<godot::PackedFloat64Array, double>(value); }

godot::PackedInt64Array to_PackedInt64Array(v8::Local<v8::Value> value) {
	if (value->IsBigInt64Array()) return packed_from_typed<godot::PackedInt64Array, int64_t>(value);
	godot::PackedInt64Array out;
	if (!value->IsArray()) return out;
	Runtime* runtime = Runtime::existing();
	v8::Local<v8::Array> array = value.As<v8::Array>();
	out.resize(array->Length());
	for (uint32_t at = 0; at < array->Length(); ++at) {
		v8::Local<v8::Value> element = array->Get(runtime->local_context(), at).ToLocalChecked();
		out.set(at, element->IsBigInt() ? element.As<v8::BigInt>()->Int64Value() : element->IntegerValue(runtime->local_context()).FromMaybe(0));
	}
	return out;
}

bool packed_int64_argument(const v8::FunctionCallbackInfo<v8::Value>& info, int index, godot::PackedInt64Array& out) {
	v8::Local<v8::Value> value = info[index];
	if (value->IsBigInt64Array() || value->IsArray() || value->IsNullOrUndefined()) {
		out = to_PackedInt64Array(value);
		return true;
	}
	throw_type_error(info.GetIsolate(), "a PackedInt64Array argument takes a BigInt64Array or an array of integers");
	return false;
}

godot::PackedStringArray to_PackedStringArray(v8::Local<v8::Value> value) { return packed_values_from_js<godot::PackedStringArray>(value); }
godot::PackedVector2Array to_PackedVector2Array(v8::Local<v8::Value> value) { return packed_values_from_js<godot::PackedVector2Array>(value); }
godot::PackedVector3Array to_PackedVector3Array(v8::Local<v8::Value> value) { return packed_values_from_js<godot::PackedVector3Array>(value); }
godot::PackedVector4Array to_PackedVector4Array(v8::Local<v8::Value> value) { return packed_values_from_js<godot::PackedVector4Array>(value); }
godot::PackedColorArray to_PackedColorArray(v8::Local<v8::Value> value) { return packed_values_from_js<godot::PackedColorArray>(value); }

struct NoResult {};

void vararg_method(const v8::FunctionCallbackInfo<v8::Value>& info) {
	GDExtensionObjectPtr self = receiver(info);
	if (self == nullptr) return throw_freed(info);
	method_call(info, self);
}

void vararg_static(const v8::FunctionCallbackInfo<v8::Value>& info) {
	method_call(info, nullptr);
}

void vararg_utility(const v8::FunctionCallbackInfo<v8::Value>& info) {
	utility_call<Variant>(info);
}

// (value, method, ...arguments) for a method of a value type that values.js does not implement, or
// (Variant type, method, ...arguments) for a static one: through the engine's Variant call, as GDScript calls it.
void value_type_call(const v8::FunctionCallbackInfo<v8::Value>& info, bool is_static) {
	v8::Isolate* isolate = info.GetIsolate();
	int count = info.Length() - 2;
	if (count < 0) return throw_type_error(isolate, "a value type call takes a value and a method name");
	std::vector<Variant> arguments;
	arguments.reserve(static_cast<size_t>(count));
	std::vector<const Variant*> pointers(static_cast<size_t>(count));
	for (int at = 0; at < count; ++at) arguments.push_back(to_variant(info[at + 2]));
	for (int at = 0; at < count; ++at) pointers[static_cast<size_t>(at)] = &arguments[static_cast<size_t>(at)];
	godot::StringName method = cached_string_name(info[1]);
	Variant result;
	GDExtensionCallError error = {GDEXTENSION_CALL_OK, 0, 0};
	if (is_static) {
		Variant::callp_static(static_cast<Variant::Type>(integer_at(info, 0)), method, pointers.data(), count, result, error);
	} else {
		Variant self = to_variant(info[0]);
		self.callp(method, pointers.data(), count, result, error);
	}
	if (error.error != GDEXTENSION_CALL_OK) return call_error(isolate, error);
	info.GetReturnValue().Set(to_js(result));
}

void value_method(const v8::FunctionCallbackInfo<v8::Value>& info) {
	value_type_call(info, false);
}

void value_static(const v8::FunctionCallbackInfo<v8::Value>& info) {
	value_type_call(info, true);
}

void vararg_utility_string(const v8::FunctionCallbackInfo<v8::Value>& info) {
	utility_call<godot::String>(info);
}

void vararg_utility_void(const v8::FunctionCallbackInfo<v8::Value>& info) {
	utility_call<NoResult>(info);
}

}
