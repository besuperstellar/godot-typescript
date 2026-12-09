#pragma once

#include <cstdint>

#include <godot_cpp/godot.hpp>
#include <godot_cpp/variant/aabb.hpp>
#include <godot_cpp/variant/array.hpp>
#include <godot_cpp/variant/basis.hpp>
#include <godot_cpp/variant/callable.hpp>
#include <godot_cpp/variant/color.hpp>
#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/node_path.hpp>
#include <godot_cpp/variant/packed_byte_array.hpp>
#include <godot_cpp/variant/packed_color_array.hpp>
#include <godot_cpp/variant/packed_float32_array.hpp>
#include <godot_cpp/variant/packed_float64_array.hpp>
#include <godot_cpp/variant/packed_int32_array.hpp>
#include <godot_cpp/variant/packed_int64_array.hpp>
#include <godot_cpp/variant/packed_string_array.hpp>
#include <godot_cpp/variant/packed_vector2_array.hpp>
#include <godot_cpp/variant/packed_vector3_array.hpp>
#include <godot_cpp/variant/packed_vector4_array.hpp>
#include <godot_cpp/variant/plane.hpp>
#include <godot_cpp/variant/projection.hpp>
#include <godot_cpp/variant/quaternion.hpp>
#include <godot_cpp/variant/rect2.hpp>
#include <godot_cpp/variant/rect2i.hpp>
#include <godot_cpp/variant/rid.hpp>
#include <godot_cpp/variant/string.hpp>
#include <godot_cpp/variant/string_name.hpp>
#include <godot_cpp/variant/transform2d.hpp>
#include <godot_cpp/variant/transform3d.hpp>
#include <godot_cpp/variant/variant.hpp>
#include <godot_cpp/variant/vector2.hpp>
#include <godot_cpp/variant/vector2i.hpp>
#include <godot_cpp/variant/vector3.hpp>
#include <godot_cpp/variant/vector3i.hpp>
#include <godot_cpp/variant/vector4.hpp>
#include <godot_cpp/variant/vector4i.hpp>
#include <v8.h>

namespace jsb {

constexpr int MAX_OBJECT_ARGUMENTS = 8;

struct MethodData {
	GDExtensionMethodBindPtr bind = nullptr;
	GDExtensionPtrUtilityFunction utility = nullptr;
	bool returns_reference = false;
	int tag_count = 0;
	void* tags[MAX_OBJECT_ARGUMENTS] = {};
	uint8_t string_name_arguments = 0;
};

struct MethodEntry {
	const char* name;
	uint32_t hash;
	v8::FunctionCallback marshaller;
	bool is_static;
	bool returns_reference;
	int object_argument_count;
	const char* object_classes[MAX_OBJECT_ARGUMENTS];
	uint8_t string_name_arguments;
};

struct ClassEntry {
	const char* name;
	int parent;
	bool instantiable;
	bool ref_counted;
	// api_type "editor": an export template lacks the class, and Godot refuses its singleton outside the editor.
	bool editor_only;
	const MethodEntry* methods;
	int method_count;
};

struct UtilityEntry {
	const char* name;
	uint32_t hash;
	v8::FunctionCallback marshaller;
};

struct SingletonEntry {
	const char* name;
	int class_index;
};

extern const ClassEntry classes[];
extern const int class_count;
extern const UtilityEntry utilities[];
extern const int utility_count;
extern const SingletonEntry singletons[];
extern const int singleton_count;
extern const char* layer_source;
extern const char* layer_source_hash;

double* scratch();

inline const MethodData* method_data(const v8::FunctionCallbackInfo<v8::Value>& info) {
	return static_cast<const MethodData*>(info.Data().As<v8::External>()->Value());
}

inline GDExtensionObjectPtr receiver(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Local<v8::Object> self = info.This();
	return self->InternalFieldCount() > 0 ? self->GetAlignedPointerFromInternalField(0) : nullptr;
}

void throw_freed(const v8::FunctionCallbackInfo<v8::Value>& info);
void throw_type_error(v8::Isolate* isolate, const char* message);

inline double number_at(const v8::FunctionCallbackInfo<v8::Value>& info, int index) {
	v8::Local<v8::Value> value = info[index];
	if (value->IsNumber()) return value.As<v8::Number>()->Value();
	return value->NumberValue(info.GetIsolate()->GetCurrentContext()).FromMaybe(0.0);
}

inline int64_t integer_at(const v8::FunctionCallbackInfo<v8::Value>& info, int index) {
	v8::Local<v8::Value> value = info[index];
	if (value->IsNumber()) return static_cast<int64_t>(value.As<v8::Number>()->Value());
	if (value->IsBigInt()) return value.As<v8::BigInt>()->Int64Value();
	return value->IntegerValue(info.GetIsolate()->GetCurrentContext()).FromMaybe(0);
}

const godot::String& cached_string(v8::Local<v8::Value> value);
const godot::StringName& cached_string_name(v8::Local<v8::Value> value);
const godot::NodePath& cached_node_path(v8::Local<v8::Value> value);
// A StringName Variant for a JS string, from the same kind of cache as cached_string_name, to pass by address.
const godot::Variant& cached_string_name_variant(v8::Local<v8::String> value);
bool object_argument(const v8::FunctionCallbackInfo<v8::Value>& info, int index, void* tag, GDExtensionObjectPtr& out);
bool packed_int64_argument(const v8::FunctionCallbackInfo<v8::Value>& info, int index, godot::PackedInt64Array& out);

godot::Variant to_variant(v8::Local<v8::Value> value);
// Replaces the engine-owned Variant at result with value, built in place: a godot-cpp Variant move swaps its 24
// bytes one at a time and destroys the temporary through the engine.
void set_result(GDExtensionVariantPtr result, v8::Local<v8::Value> value);
v8::Local<v8::Value> to_js(const godot::Variant& value);
v8::Local<v8::Value> wrap(GDExtensionObjectPtr owner, bool owns_reference);

godot::Array to_array(v8::Local<v8::Value> value);
godot::Array to_typed_array(v8::Local<v8::Value> value, godot::Variant::Type type, const char* class_name);
godot::Dictionary to_dictionary(v8::Local<v8::Value> value);
godot::Callable to_callable(v8::Local<v8::Value> value);
godot::RID to_rid(v8::Local<v8::Value> value);
godot::PackedByteArray to_PackedByteArray(v8::Local<v8::Value> value);
godot::PackedInt32Array to_PackedInt32Array(v8::Local<v8::Value> value);
godot::PackedInt64Array to_PackedInt64Array(v8::Local<v8::Value> value);
godot::PackedFloat32Array to_PackedFloat32Array(v8::Local<v8::Value> value);
godot::PackedFloat64Array to_PackedFloat64Array(v8::Local<v8::Value> value);
godot::PackedStringArray to_PackedStringArray(v8::Local<v8::Value> value);
godot::PackedVector2Array to_PackedVector2Array(v8::Local<v8::Value> value);
godot::PackedVector3Array to_PackedVector3Array(v8::Local<v8::Value> value);
godot::PackedVector4Array to_PackedVector4Array(v8::Local<v8::Value> value);
godot::PackedColorArray to_PackedColorArray(v8::Local<v8::Value> value);

void vararg_method(const v8::FunctionCallbackInfo<v8::Value>& info);
void vararg_static(const v8::FunctionCallbackInfo<v8::Value>& info);
void vararg_utility(const v8::FunctionCallbackInfo<v8::Value>& info);
void vararg_utility_string(const v8::FunctionCallbackInfo<v8::Value>& info);
void vararg_utility_void(const v8::FunctionCallbackInfo<v8::Value>& info);
void value_method(const v8::FunctionCallbackInfo<v8::Value>& info);
void value_static(const v8::FunctionCallbackInfo<v8::Value>& info);

}
